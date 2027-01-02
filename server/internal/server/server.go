// Package server is Saldo's HTTP layer: the JSON API under /api (the
// contract is docs/api.md), the health endpoints and the built web app.
package server

import (
	"context"
	"database/sql"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ai"
	"github.com/BertVanBaelen/Saldo/server/internal/auth"
	"github.com/BertVanBaelen/Saldo/server/internal/banklink"
	"github.com/BertVanBaelen/Saldo/server/internal/clock"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/mail"
	"github.com/BertVanBaelen/Saldo/server/internal/notify"
	"github.com/BertVanBaelen/Saldo/server/internal/prices"
	"github.com/BertVanBaelen/Saldo/server/internal/push"
	"github.com/BertVanBaelen/Saldo/server/internal/ratelimit"
	"github.com/BertVanBaelen/Saldo/server/internal/saxo"
	"github.com/BertVanBaelen/Saldo/server/internal/till"
)

// DemoViewer is the user demo mode acts as (Bert); DemoPartner is the other
// demo user, reached with GET /api/demo/as/partner (demo mode only).
const (
	DemoViewer  int64 = 1
	DemoPartner int64 = 2
)

// SyncCooldown is the minimum time between two "Sync now" calls of a user.
const SyncCooldown = 15 * time.Minute

// Syncer runs "Sync now" for the viewer's connections. The server calls it
// in the background and answers the request at once.
type Syncer interface {
	Sync(ctx context.Context, viewer int64, now time.Time) error
}

// Options configure the HTTP handler.
type Options struct {
	DB      *sql.DB
	Version string
	Demo    bool
	Clock   clock.Clock
	WebDir  string // built web app; empty or missing shows a short notice
	Logger  *slog.Logger
	// Viewer, when set, resolves the signed-in user instead of the device
	// cookie (for tests). Demo mode acts as DemoViewer without a cookie.
	Viewer func(*http.Request) (int64, bool)
	// ViewerDevice, with Viewer (tests only), gives the session's device;
	// without it the session has none.
	ViewerDevice func(*http.Request) int64
	Syncer       Syncer
	// Bank links bank accounts (docs/api.md, "Bank link"); nil answers 503
	// on those routes.
	Bank *banklink.Service
	// Prices asks closing prices with each user's own key (2.0, docs/api.md,
	// "Prices"); nil answers 503 on those routes.
	Prices *prices.Service
	// Broker signs users in at Saxo with their own app (2.0, docs/api.md, "Saxo");
	// nil answers 503 on those routes.
	Broker *saxo.Service
	// Mailer sends the sign-in mails; nil means mail is not configured and
	// the endpoints that need it answer 503.
	Mailer mail.Sender
	// PublicURL is the address Saldo is opened on (no trailing slash): the
	// trusted origin, the cookie's Secure flag and the links in mails.
	PublicURL string
	// Push sends Web Push messages (0.9-2): push.Web when public_url is
	// https, push.Fake in demo mode, nil when push is off (GET /api/push/key
	// then answers enabled false and the other push routes 503).
	Push push.Sender
	// PushKey is the VAPID public key browsers subscribe with (base64url
	// uncompressed P-256 point, push.LoadOrCreateKeys).
	PushKey string
	// AI is the home-ai add-on (1.4): ai.HTTP when ai_secret is set, ai.Fake in
	// demo mode, nil when it is off (GET /api/ai/status then answers enabled
	// false). The job that fills the suggestions lives in cmd/saldo, not here.
	AI ai.Classifier
	// Notify is the notification dispatcher (0.9-3b): a new device's
	// "Nieuw toestel aangemeld" goes through it (e-mail always, push to the
	// user's other devices). nil (tests, demo) sends the direct mail as before.
	Notify *notify.Service
	// Now is the clock of rate limits, sign-in codes, links and devices;
	// time.Now when nil.
	Now func() time.Time
	// ReceiptDir holds the PDFs of till receipts (1.2, <state dir>/receipts);
	// empty switches uploads off (503).
	ReceiptDir string
	// ReadPDF reads a stored PDF into lines; till.Read (pdftotext) when nil.
	// Tests replace it so they need no PDF reader.
	ReadPDF func(ctx context.Context, path string) (till.Parsed, error)
}

// Server holds the handler's dependencies.
type Server struct {
	opts     Options
	db       *sql.DB
	store    *ledger.Store
	auth     *auth.Store
	pushes   *push.Store
	log      *slog.Logger
	cooldown *ratelimit.Cooldown
	limits   limits
	imports  importLimits
	// receiptUploads limits receipt uploads per user.
	receiptUploads *ratelimit.Limiter
	secure         bool // device cookie only over https
	mails          sync.WaitGroup
	syncs          sync.WaitGroup // background syncs, for tests
	runsMu         sync.Mutex
	runs           map[int64]syncRun
	mux            *http.ServeMux
}

// New returns the complete HTTP handler with its middleware.
func New(o Options) http.Handler {
	_, h := newServer(o)
	return h
}

func newServer(o Options) (*Server, http.Handler) {
	if o.Logger == nil {
		o.Logger = slog.New(slog.DiscardHandler)
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	s := &Server{
		opts:           o,
		db:             o.DB,
		store:          ledger.New(o.DB),
		auth:           auth.New(o.DB, o.Now),
		pushes:         push.NewStore(o.DB),
		log:            o.Logger,
		cooldown:       ratelimit.NewCooldown(SyncCooldown, o.Now),
		limits:         newLimits(o.Now),
		imports:        importLimits{preview: ratelimit.NewLimiter(60, time.Hour, o.Now), run: ratelimit.NewLimiter(20, time.Hour, o.Now)},
		receiptUploads: ratelimit.NewLimiter(40, time.Hour, o.Now),
		secure:         strings.HasPrefix(o.PublicURL, "https://"),
		runs:           map[int64]syncRun{},
		mux:            http.NewServeMux(),
	}
	s.routes()
	s.planningRoutes()
	s.receivableRoutes()
	s.receiptRoutes()
	s.sweepReceiptFiles()

	csrf := http.NewCrossOriginProtection()
	if u, err := url.Parse(o.PublicURL); err == nil && u.Host != "" {
		if err := csrf.AddTrustedOrigin(u.Scheme + "://" + u.Host); err != nil {
			s.log.Error("public_url is not a usable origin", "error", err)
		}
	}
	csrf.SetDenyHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusForbidden, "forbidden", "Deze aanvraag komt niet van Saldo zelf en is geweigerd.")
	}))
	return s, s.logRequests(s.recoverPanics(securityHeaders(csrf.Handler(s.requireViewer(s.mux)), s.secure)))
}

func (s *Server) routes() {
	m := s.mux
	m.HandleFunc("GET /api/health", s.health)
	m.HandleFunc("GET /healthz", s.health)
	if s.opts.Demo {
		m.HandleFunc("GET /api/demo/as/{who}", s.demoAs)
	}
	m.HandleFunc("GET /api/me", s.getMe)
	m.HandleFunc("PATCH /api/me", s.patchMe)
	m.HandleFunc("PUT /api/me/preferences", s.putPreferences)
	m.HandleFunc("PUT /api/me/password", s.putPassword)
	m.HandleFunc("POST /api/auth/login", s.postLogin)
	m.HandleFunc("POST /api/auth/verify", s.postVerify)
	m.HandleFunc("POST /api/auth/logout", s.postLogout)
	m.HandleFunc("GET /api/auth/token/{token}", s.getToken)
	m.HandleFunc("POST /api/auth/redeem", s.postRedeem)
	m.HandleFunc("GET /api/devices", s.listDevices)
	m.HandleFunc("DELETE /api/devices/{id}", s.deleteDevice)
	m.HandleFunc("POST /api/devices/sign-out-others", s.signOutOthers)
	m.HandleFunc("GET /api/users", s.listUsers)
	m.HandleFunc("POST /api/users/invitations", s.postInvitation)
	m.HandleFunc("DELETE /api/users/invitations/{id}", s.deleteInvitation)
	m.HandleFunc("POST /api/users/{id}/password-reset", s.postPasswordReset)
	m.HandleFunc("GET /api/users/{id}/removal-preview", s.getUserRemovalPreview)
	m.HandleFunc("DELETE /api/users/{id}", s.deleteUser)
	m.HandleFunc("GET /api/accounts", s.listAccounts)
	m.HandleFunc("POST /api/accounts", s.postAccount)
	m.HandleFunc("PATCH /api/accounts/{id}", s.patchAccount)
	m.HandleFunc("DELETE /api/accounts/{id}", s.deleteAccount)
	m.HandleFunc("POST /api/accounts/{id}/leave", s.postLeave)
	m.HandleFunc("PUT /api/accounts/{id}/balance", s.putBalance)
	m.HandleFunc("PATCH /api/accounts/{id}/members/{userId}", s.patchMember)
	m.HandleFunc("POST /api/accounts/{id}/convert-rules", s.postConvertRules)
	m.HandleFunc("GET /api/accounts/{id}/contributions", s.getContributions)
	m.HandleFunc("POST /api/accounts/{id}/contribution-senders", s.postContributionSender)
	m.HandleFunc("DELETE /api/accounts/{id}/contribution-senders/{senderId}", s.deleteContributionSender)
	m.HandleFunc("PUT /api/accounts/{id}/contribution-shares", s.putContributionShares)
	m.HandleFunc("POST /api/accounts/{id}/contributors", s.postContributor)
	m.HandleFunc("PATCH /api/accounts/{id}/contributors/{contributorId}", s.patchContributor)
	m.HandleFunc("DELETE /api/accounts/{id}/contributors/{contributorId}", s.deleteContributor)
	m.HandleFunc("PUT /api/accounts/{id}/contributors/{contributorId}/link", s.putContributorLink)
	m.HandleFunc("POST /api/accounts/{id}/contributors/{contributorId}/link-answer", s.postContributorLinkAnswer)
	m.HandleFunc("GET /api/join-offers", s.listJoinOffers)
	m.HandleFunc("POST /api/join-offers/{id}/accept", s.acceptJoinOffer)
	m.HandleFunc("DELETE /api/join-offers/{id}", s.deleteJoinOffer)
	m.HandleFunc("GET /api/accounts/{id}/invitable", s.getInvitable)
	m.HandleFunc("POST /api/accounts/{id}/invitations", s.postAccountInvitation)
	m.HandleFunc("POST /api/invitations/{id}/accept", s.acceptAccountInvitation)
	m.HandleFunc("DELETE /api/invitations/{id}", s.deleteAccountInvitation)
	m.HandleFunc("POST /api/notices/{id}/read", s.postNoticeRead)
	m.HandleFunc("POST /api/category-notices/{id}/read", s.postCategoryNoticeRead)
	m.HandleFunc("GET /api/accounts/{id}/balances", s.listBalances)
	m.HandleFunc("GET /api/accounts/{id}/transfers", s.listIncomingTransfers)
	m.HandleFunc("GET /api/accounts/{id}/growth", s.getGrowth)
	m.HandleFunc("GET /api/wealth", s.getWealth)
	m.HandleFunc("GET /api/accounts/{id}/positions", s.getPositions)
	m.HandleFunc("POST /api/accounts/{id}/trades", s.postTrade)
	m.HandleFunc("PATCH /api/trades/{id}", s.patchTrade)
	m.HandleFunc("DELETE /api/trades/{id}", s.deleteTrade)
	m.HandleFunc("PUT /api/positions/{id}/price", s.putPositionPrice)
	m.HandleFunc("GET /api/prices/key", s.getPriceKey)
	m.HandleFunc("PUT /api/prices/key", s.putPriceKey)
	m.HandleFunc("DELETE /api/prices/key", s.deletePriceKey)
	m.HandleFunc("GET /api/prices/lookup", s.getPriceLookup)
	m.HandleFunc("GET /api/broker/saxo", s.getBroker)
	m.HandleFunc("PUT /api/broker/saxo", s.putBroker)
	m.HandleFunc("DELETE /api/broker/saxo", s.deleteBroker)
	m.HandleFunc("POST /api/broker/saxo/login", s.postBrokerLogin)
	m.HandleFunc("POST /api/broker/saxo/callback", s.postBrokerCallback)
	m.HandleFunc("GET /api/transactions", s.listTransactions)
	m.HandleFunc("GET /api/export", s.getExport)
	m.HandleFunc("GET /api/reports/months", s.getReportMonths)
	m.HandleFunc("GET /api/reports/budgets", s.getReportBudgets)
	m.HandleFunc("GET /api/reports/balances", s.getReportBalances)
	m.HandleFunc("GET /api/reports/receipt", s.getReportReceipt)
	m.HandleFunc("PATCH /api/transactions/{id}", s.patchTransaction)
	m.HandleFunc("GET /api/transactions/{id}/similar", s.getSimilar)
	m.HandleFunc("POST /api/transactions/{id}/similar", s.postSimilar)
	m.HandleFunc("PUT /api/transactions/{id}/split", s.putSplit)
	m.HandleFunc("DELETE /api/transactions/{id}/split", s.deleteSplit)
	m.HandleFunc("PUT /api/transactions/{id}/transfer", s.putTransfer)
	m.HandleFunc("GET /api/alerts", s.listAlerts)
	m.HandleFunc("GET /api/connections", s.listConnections)
	m.HandleFunc("DELETE /api/connections/{id}", s.deleteConnection)
	m.HandleFunc("POST /api/sync", s.postSync)
	m.HandleFunc("GET /api/sync", s.getSync)
	m.HandleFunc("GET /api/bank/enablebanking", s.getEnableBanking)
	m.HandleFunc("PUT /api/bank/enablebanking", s.putEnableBanking)
	m.HandleFunc("POST /api/bank/link", s.postBankLink)
	m.HandleFunc("POST /api/bank/callback", s.postBankCallback)
	m.HandleFunc("POST /api/imports/preview", s.postImportPreview)
	m.HandleFunc("POST /api/imports", s.postImport)
	m.HandleFunc("GET /api/imports", s.listImports)
	m.HandleFunc("GET /api/imports/mappings", s.getImportMappings)
	m.HandleFunc("PUT /api/imports/mappings", s.putImportMappings)
	m.HandleFunc("POST /api/imports/{id}/reapply-categories", s.postReapplyCategories)
	m.HandleFunc("GET /api/imports/{id}/undo-preview", s.getUndoPreview)
	m.HandleFunc("POST /api/imports/{id}/undo", s.postUndo)
	m.HandleFunc("GET /api/categories", s.listCategories)
	m.HandleFunc("POST /api/categories", s.postCategory)
	m.HandleFunc("PATCH /api/categories/{id}", s.patchCategory)
	m.HandleFunc("DELETE /api/categories/{id}", s.deleteCategory)
	m.HandleFunc("PUT /api/categories/order", s.putCategoriesOrder)
	m.HandleFunc("POST /api/categories/{id}/merge", s.postCategoryMerge)
	m.HandleFunc("GET /api/rules", s.listRules)
	m.HandleFunc("POST /api/rules", s.postRule)
	m.HandleFunc("POST /api/rules/apply", s.applyRules)
	m.HandleFunc("POST /api/rules/preview", s.postRulePreview)
	m.HandleFunc("PUT /api/rules/order", s.putRulesOrder)
	m.HandleFunc("POST /api/rules/{id}/apply", s.postRuleApply)
	m.HandleFunc("PATCH /api/rules/{id}", s.patchRule)
	m.HandleFunc("DELETE /api/rules/{id}", s.deleteRule)
	m.HandleFunc("GET /api/push/key", s.getPushKey)
	m.HandleFunc("PUT /api/push/subscription", s.putPushSubscription)
	m.HandleFunc("DELETE /api/push/subscription", s.deletePushSubscription)
	m.HandleFunc("GET /api/notifications", s.getNotifications)
	m.HandleFunc("PUT /api/notifications", s.putNotifications)
	m.HandleFunc("POST /api/notifications/test", s.postNotificationTest)
	m.HandleFunc("GET /api/ai/status", s.getAIStatus)
	m.HandleFunc("GET /api/transactions/{id}/ai", s.getTransactionAI)
	m.HandleFunc("POST /api/transactions/{id}/ai", s.postTransactionAI)
	m.HandleFunc("GET /api/suggestions", s.listSuggestions)
	m.HandleFunc("POST /api/suggestions/confirm", s.postSuggestionConfirm)
	m.HandleFunc("POST /api/suggestions/dismiss", s.postSuggestionDismiss)
	m.HandleFunc("GET /api/suggestions/backfill", s.getBackfill)
	m.HandleFunc("POST /api/suggestions/backfill", s.postBackfill)
	m.HandleFunc("GET /mail/", s.getMailImage)
	m.HandleFunc("/api/", s.apiFallback)
	m.HandleFunc("/api", s.apiFallback)
	m.HandleFunc("/", s.serveWeb)
}

// now is the server's current time (Brussels, with the demo date override).
func (s *Server) now() time.Time { return s.opts.Clock.Now() }
