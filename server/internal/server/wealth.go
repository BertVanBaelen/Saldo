package server

import (
	"net/http"

	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

// Growth of savings and investments (2.0, docs/api.md "Savings and
// investments"). All arithmetic is in the wealth package.

const (
	msgWealthPeriod = "Kies 6 maanden, 1 jaar of alles."
	msgWealthType   = "Groei bestaat alleen voor sparen en beleggen."
)

// The wire shape. Growth is over the period, Total since the beginning. Unknown
// belongs to Growth and TotalUnknown to Total: an amount has no own money filled
// in, so what it earned is not in there.
type (
	wealthFigures struct {
		Period       string         `json:"period"`
		From         *string        `json:"from"` // nil while there is nothing
		Value        int64          `json:"value"`
		Own          int64          `json:"own"`
		Growth       int64          `json:"growth"`
		Total        int64          `json:"total"`
		Unknown      bool           `json:"unknown"`
		TotalUnknown bool           `json:"totalUnknown"`
		Points       []wealth.Point `json:"points"`
	}
	growthBody struct {
		wealthFigures
		Today         string            `json:"today"`
		PercentTenths *int64            `json:"percentTenths"` // of Total; nil for savings
		Transfers     []wealth.Transfer `json:"transfers"`
		PricesFrom    *string           `json:"pricesFrom"` // the first closing price, when the account began before it
	}
	savingsFigures struct {
		Value        int64 `json:"value"`
		Growth       int64 `json:"growth"`
		Total        int64 `json:"total"`
		Unknown      bool  `json:"unknown"`
		TotalUnknown bool  `json:"totalUnknown"`
	}
	investmentFigures struct {
		savingsFigures
		PercentTenths *int64 `json:"percentTenths"`
	}
	wealthAccountFigures struct {
		ID            int64  `json:"id"`
		Value         int64  `json:"value"`
		Total         int64  `json:"total"`
		TotalUnknown  bool   `json:"totalUnknown"`
		PercentTenths *int64 `json:"percentTenths"`
	}
	wealthBody struct {
		wealthFigures
		Investments investmentFigures      `json:"investments"`
		Savings     savingsFigures         `json:"savings"`
		Accounts    []wealthAccountFigures `json:"accounts"`
	}
)

// figures are those of lines over a period that starts on start ("" is all).
func figures(lines []wealth.Line, period, start, today string) wealthFigures {
	first := wealth.Start(lines)
	f := wealthFigures{Period: period, Points: []wealth.Point{}}
	if first != "" {
		from := max(start, first)
		f.From, f.Points = &from, wealth.Chart(lines, from, today)
	}
	f.Value, f.Own = wealth.At(lines, today)
	// start, not From: an opening gain of an account that began inside the period is not the period's
	f.Growth = wealth.Growth(lines, start, today)
	f.Total = wealth.Growth(lines, "", today)
	f.Unknown, f.TotalUnknown = wealth.Unknown(lines, start), wealth.Unknown(lines, "")
	return f
}

// wealthPeriod reads period; ok is false once the answer is written.
func (s *Server) wealthPeriod(w http.ResponseWriter, r *http.Request) (period, start, today string, ok bool) {
	period, today = r.URL.Query().Get("period"), s.brusselsToday()
	start, ok = wealth.PeriodStart(period, today)
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid", msgWealthPeriod)
	}
	return period, start, today, ok
}

func (s *Server) getGrowth(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgAccountNotFound)
	if !ok {
		return
	}
	period, start, today, ok := s.wealthPeriod(w, r)
	if !ok {
		return
	}
	list, err := s.store.Wealth(r.Context(), viewerOf(r), id, s.now())
	if err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	if len(list) == 0 {
		writeError(w, http.StatusBadRequest, "invalid", msgWealthType)
		return
	}
	a := list[0]
	lines := []wealth.Line{a.Line}
	out := growthBody{wealthFigures: figures(lines, period, start, today), Today: today, Transfers: append([]wealth.Transfer{}, a.Transfers...), PricesFrom: a.PricesFrom}
	if a.Account.Type == "investment" {
		out.PercentTenths = wealth.Percent(lines, today)
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) getWealth(w http.ResponseWriter, r *http.Request) {
	scope := r.URL.Query().Get("scope")
	if !inScope(scope, "personal") && !inScope(scope, "shared") {
		writeError(w, http.StatusBadRequest, "invalid", msgPlanScope)
		return
	}
	period, start, today, ok := s.wealthPeriod(w, r)
	if !ok {
		return
	}
	list, err := s.store.Wealth(r.Context(), viewerOf(r), 0, s.now())
	if err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	out := wealthBody{Accounts: []wealthAccountFigures{}}
	var all, investments, savings []wealth.Line
	for _, a := range list {
		if !inScope(scope, a.Account.Kind) {
			continue
		}
		one := []wealth.Line{a.Line}
		row := wealthAccountFigures{ID: a.Account.ID, Total: wealth.Growth(one, "", today), TotalUnknown: wealth.Unknown(one, "")}
		row.Value, _ = wealth.At(one, today)
		all = append(all, a.Line)
		if a.Account.Type == "investment" {
			row.PercentTenths = wealth.Percent(one, today)
			investments = append(investments, a.Line)
		} else {
			savings = append(savings, a.Line)
		}
		out.Accounts = append(out.Accounts, row)
	}
	group := func(lines []wealth.Line) savingsFigures {
		value, _ := wealth.At(lines, today)
		return savingsFigures{
			Value: value, Growth: wealth.Growth(lines, start, today), Total: wealth.Growth(lines, "", today),
			Unknown: wealth.Unknown(lines, start), TotalUnknown: wealth.Unknown(lines, ""),
		}
	}
	out.wealthFigures = figures(all, period, start, today)
	out.Investments = investmentFigures{group(investments), wealth.Percent(investments, today)}
	out.Savings = group(savings)
	writeJSON(w, http.StatusOK, out)
}
