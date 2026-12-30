// Command saldo is the Saldo server: a self-hosted personal finance app that
// runs as a Home Assistant add-on.
//
// Usage:
//
//	saldo [serve]     run the server (default)
//	saldo healthcheck exit 0 when the local server answers /healthz
//	saldo version     print the version
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ai"
	"github.com/BertVanBaelen/Saldo/server/internal/auth"
	"github.com/BertVanBaelen/Saldo/server/internal/bank/fake"
	"github.com/BertVanBaelen/Saldo/server/internal/banklink"
	"github.com/BertVanBaelen/Saldo/server/internal/categorise"
	"github.com/BertVanBaelen/Saldo/server/internal/clock"
	"github.com/BertVanBaelen/Saldo/server/internal/config"
	"github.com/BertVanBaelen/Saldo/server/internal/db"
	"github.com/BertVanBaelen/Saldo/server/internal/demo"
	"github.com/BertVanBaelen/Saldo/server/internal/jobs"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/mail"
	"github.com/BertVanBaelen/Saldo/server/internal/notify"
	"github.com/BertVanBaelen/Saldo/server/internal/prices"
	"github.com/BertVanBaelen/Saldo/server/internal/push"
	"github.com/BertVanBaelen/Saldo/server/internal/saxo"
	"github.com/BertVanBaelen/Saldo/server/internal/secrets"
	"github.com/BertVanBaelen/Saldo/server/internal/server"
)

// version is set at build time: -ldflags "-X main.version=2.0.0".
var version = "2.0.0"

func main() {
	cmd := "serve"
	if len(os.Args) > 1 {
		cmd = os.Args[1]
	}
	var err error
	switch cmd {
	case "serve":
		err = serve()
	case "healthcheck":
		err = healthcheck()
	case "mail-preview":
		err = mailPreview(os.Args[2:])
	case "version", "--version", "-v":
		fmt.Println(version)
	default:
		fmt.Fprintf(os.Stderr, "usage: saldo [serve|healthcheck|version]\n")
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "saldo:", err)
		os.Exit(1)
	}
}

// aiHostWarning is the one line logged when ai_secret is set but ai_host is
// empty or is not a host name. It names the option and never shows its value.
const aiHostWarning = "ai_secret is set, but ai_host is missing or is not a host name in lower case: AI suggestions are off; enter the host name of the Home AI add-on as ai_host (the Home AI page shows it)"

// aiHost is the host of the home-ai add-on: ai_host as it is when it is a bare
// host name or IPv4 address (ai.ValidHost), otherwise ("", false). There is no
// default: the old derivation from Saldo's own host name cannot work across
// repositories.
func aiHost(a config.AI) (string, bool) {
	if !ai.ValidHost(a.Host) {
		return "", false
	}
	return a.Host, true
}

func serve() error {
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}
	log := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: cfg.LogLevel}))
	slog.SetDefault(log)
	log.Info("saldo starting", "version", version, "addr", cfg.Addr, "state_dir", cfg.StateDir,
		"web_dir", cfg.WebDir, "demo", cfg.Demo, "today", cfg.Today)

	clk, err := clock.New(cfg.Today)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	database, err := db.Open(cfg.DBPath())
	if err != nil {
		return err
	}
	defer database.Close()
	if _, err := db.Migrate(ctx, database, db.Migrations(), filepath.Join(cfg.StateDir, "backups"), log); err != nil {
		return err
	}
	// The default category tree, once, on a database without categories.
	if err := categorise.SeedDefaults(ctx, database); err != nil {
		return err
	}

	// The key that seals the bank credentials lives next to the database, not
	// in it (analysis 7).
	box, err := secrets.Load(filepath.Join(cfg.StateDir, "secret.key"))
	if err != nil {
		return err
	}
	open := banklink.EnableBanking
	if cfg.Demo {
		open = demo.Bank
	}
	links := banklink.New(database, box, open, nil, log)
	var priceClient prices.Client = prices.EODHD{}
	var brokerClient saxo.Client = saxo.OpenAPI{}
	brokerNow := time.Now
	if cfg.Demo { // nothing leaves the demo
		priceClient, brokerClient, brokerNow = demo.Prices(), demo.Saxo(clk.Now), clk.Now
	}
	broker := saxo.New(database, box, brokerClient, brokerNow, log)

	opts := server.Options{DB: database, Version: version, Demo: cfg.Demo, Clock: clk, WebDir: cfg.WebDir, Logger: log,
		PublicURL: cfg.PublicURL, Bank: links, Syncer: links,
		Prices: prices.New(database, box, priceClient, clk.Now, log), Broker: broker, ReceiptDir: filepath.Join(cfg.StateDir, "receipts")}
	switch {
	case cfg.MailLog:
		opts.Mailer = mail.Log{Logger: log}
		log.Warn("SALDO_MAIL_LOG: e-mails, including sign-in codes and links, are written to this log instead of sent")
	case cfg.SMTP.Host != "":
		opts.Mailer = mail.SMTP{Host: cfg.SMTP.Host, Port: cfg.SMTP.Port, TLS: cfg.SMTP.Security == "tls",
			Username: cfg.SMTP.User, Password: cfg.SMTP.Password, From: cfg.SMTP.From}
		log.Info("mail through SMTP", "host", cfg.SMTP.Host, "port", cfg.SMTP.Port, "security", cfg.SMTP.Security)
	default:
		log.Warn("no SMTP server configured: signing in and inviting answer 503 until smtp_host is set")
	}
	if cfg.PublicURL == "" {
		log.Warn("public_url is not set: e-mails cannot link to Saldo")
	}

	// Web Push (0.9-2): the VAPID key pair is made on first start (demo mode
	// too) and kept in the database, its private half sealed with the box.
	keys, err := push.LoadOrCreateKeys(ctx, database, box)
	if err != nil {
		return err
	}
	if keys.Renewed {
		log.Warn("push: the stored VAPID key could not be opened; a new key was made and every push subscription was removed (each app subscribes again when it is opened)")
	}
	opts.PushKey = keys.Public
	switch {
	case cfg.Demo:
		opts.Push = &push.Fake{} // nothing leaves the demo
	case strings.HasPrefix(cfg.PublicURL, "https://"):
		if web, err := push.NewWeb(keys.Private, keys.Public, cfg.PublicURL); err != nil {
			log.Error("push notifications are off", "error", err)
		} else {
			opts.Push = web
		}
	default:
		log.Warn("public_url is not https: push notifications are off (a phone subscribes only on an https address) and the sign-in cookie is not marked Secure unless Cloudflared reports https")
	}
	if cfg.Demo {
		if _, err := demo.Seed(ctx, database, fake.Provider{}, log); err != nil {
			return err
		}
		if _, err := demo.SeedReceivables(ctx, database, log); err != nil {
			return err
		}
		if _, err := demo.SeedTickets(ctx, database, log); err != nil {
			return err
		}
		if _, err := demo.SeedAI(ctx, database, log); err != nil {
			return err
		}
		if _, err := demo.SeedInvestments(ctx, database, opts.Prices, log); err != nil {
			return err
		}
		if err := demo.SeedSaxo(ctx, broker); err != nil {
			return err
		}
		// The seeded demo connections hold no session to fetch with, and the
		// story has nothing after the demo date anyway.
		opts.Syncer = demo.Syncer{Store: ledger.New(database)}
		log.Warn("demo mode: every request acts as the demo user Bert, without signing in")
	} else if err := auth.New(database, nil).Bootstrap(ctx, cfg.PublicURL, cfg.AdminRecovery, log); err != nil {
		return err
	}

	// AI suggestions (1.4): on only when ai_secret is set. Without it nothing
	// about the add-on is logged, so an installation without it stays quiet. With
	// it, ai_host must be a host name (aiHost): one warning otherwise, and no AI
	// step. The demo has a fake add-on and no AI step: nothing leaves it.
	var aiStep *ai.Service
	switch {
	case cfg.Demo:
		fake := &ai.Fake{}
		fake.SetStatus(ai.Status{Enabled: true, Provider: "demo", Model: "demo", Ready: true})
		fake.Func = func(r ai.Req) (ai.Answer, error) { // "Vraag AI" has one answer to show, a till receipt a few
			text := strings.ToLower(r.Communication)
			food := r.Counterparty == "Bakkerij De Graankorrel" || strings.Contains(text, "brood") || strings.Contains(text, "melk") || strings.Contains(text, "koekjes")
			for _, c := range r.Candidates {
				if food && c.Path == "Boodschappen" {
					return ai.Answer{CategoryID: c.ID}, nil
				}
			}
			return ai.Answer{}, nil
		}
		opts.AI = fake
	case cfg.AI.Secret != "": // config.Load trimmed it
		host, ok := aiHost(cfg.AI)
		if !ok {
			log.Warn(aiHostWarning)
			break
		}
		client := ai.HTTP{Host: host, Secret: cfg.AI.Secret}
		opts.AI = client
		aiStep = &ai.Service{Store: ledger.New(database), C: client, Log: log}
		log.Info("AI suggestions are on: the home-ai add-on is asked after each bank sync")
	}

	// The background context of the jobs and the AI step. The AI step rides on
	// each round of bank syncing (set before the first request can sync), never
	// inside a sync, and is stopped before the database closes.
	jobsCtx, stopJobs := context.WithCancel(ctx)
	jobsDone := make(chan struct{})
	if aiStep != nil {
		aiStep.Ctx = jobsCtx
		links.Observer = aiStep
	}

	// Notifications (0.9-3): the dispatcher is built before the handler, so
	// sign-in can deliver the new-device message through it (0.9-3b). Demo
	// mode keeps the direct mail and runs no triggers.
	pushes := push.NewStore(database)
	notifications := notify.New(notify.Options{DB: database, Mailer: opts.Mailer, Pushes: pushes, Push: opts.Push,
		PublicURL: cfg.PublicURL, Log: log})
	if !cfg.Demo {
		opts.Notify = notifications
	}

	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           server.New(opts),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
		ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelWarn),
	}
	errc := make(chan error, 1)
	go func() {
		log.Info("listening", "addr", cfg.Addr)
		errc <- srv.ListenAndServe()
	}()

	sched := jobs.New(clk.Now, log)
	// Demo mode has no real connections to sync at night, and tells nobody.
	if !cfg.Demo {
		sched.Every(10*time.Minute, "bank-sync", links.Nightly)
		sched.Every(10*time.Minute, "saxo", broker.Nightly) // before prices: those are asked for what is held
		// Every 15 minutes the dispatcher's triggers (bank reminders, the 07:00
		// planning warnings, joins, invitations, contributions, the 19:00
		// digest, ...) decide what is due at now; the log keeps every message
		// to once per user, channel and key. Push is off when opts.Push is nil
		// (no https public URL).
		sched.Every(15*time.Minute, "notifications", notifications.Run)
		// Subscriptions of devices that went idle (signing out deletes them at once).
		sched.Every(time.Hour, "push-prune", func(ctx context.Context, now time.Time) error {
			_, err := pushes.Prune(ctx, now.Add(-auth.DeviceIdle))
			return err
		})
	}
	sched.Every(10*time.Minute, "prices", opts.Prices.Nightly) // in demo mode on its invented prices
	go func() {
		defer close(jobsDone)
		sched.Run(jobsCtx)
	}()
	if !cfg.Demo {
		go broker.Keep(jobsCtx) // beside the jobs: one of those can take ten minutes
	}
	defer func() {
		stopJobs()
		broker.Wait() // a session on its way from Saxo is stored: the one before it is worth nothing any more; a fetch is cut off
		<-jobsDone    // before the database closes
		if aiStep != nil {
			aiStep.Wait()
		}
	}()

	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
	}
	log.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		return err
	}
	if err := <-errc; err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	log.Info("stopped")
	return nil
}

// healthcheck is for the Docker HEALTHCHECK: it calls the local /healthz.
func healthcheck() error {
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}
	port, err := cfg.Port()
	if err != nil {
		return err
	}
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get("http://127.0.0.1:" + port + "/healthz")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("healthz answered %s", resp.Status)
	}
	return nil
}
