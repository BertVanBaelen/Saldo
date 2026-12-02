# 0.9.2-2 · Start: low and high per month, and what to top up

| | |
|---|---|
| Version | [0.9.2 Improvements](README.md) |
| Status | built, to verify (written 30 Nov 2026) |
| Size | M |
| Features | IMP-2 |
| Concepts | [forecast](../../analysis/concepts/forecast.md), [buffer-and-states](../../analysis/concepts/buffer-and-states.md) |
| Screens | [start](../../analysis/screens/start.md) |
| Depends on | – (0.8-4 Start forecast and 0.8.1-6 month result, built) |
| Who | Sonnet (all steps); the lead derives the demo numbers |
| Files | `server/internal/planning/forecast_project.go` (+ `forecast_test.go`), `server/internal/server/planning_forecast.go` (+ `planning_forecast_test.go`), `docs/api.md` ("Forecast"), `web/src/lib/planning.ts`, `web/src/lib/planningMonths.ts` (+ test), `web/src/pages/StartForecast.tsx` (+ test), `web/src/styles/components.css` (`.fc-*`), `analysis/screens/start.md`, `analysis/concepts/forecast.md` |

**Builder:** use the graphify skill to find dependencies before editing, and the ponytail skill: the smallest change that fully solves the phase.

## Goal
User feedback (30 Nov 2026): "startpagina een low / high aanduiding per maand (als negatief is moet dit aangevuld worden)". Start's "Komende maanden" card shows only the expected **end** balance per month, so a dip inside the month is invisible there (the demo's Zichtrekening ends November at +€ 1.207 but sits at −€ 431,45 on 1 November). Each month column gets its lowest and highest balance, and each account gets one line saying how much to top up when its balance goes below zero (or into its buffer).

## What exists (read 30 Nov 2026)
- `StartForecast.tsx` asks `api.planning(scope, 3, undefined)` (`:88`): the running month plus 3, one `Chart` per current account (`:114-126`). Per column it shows the month, the grey `end` and the coloured month result (`:47-62`, `monthResult`, `lib/planningMonths.ts:30`). No low, no high, no top-up. Savings accounts have no forecast or buffer and are not charted (`Start.tsx` `isCurrent`).
- The server already has the **low** per month: `Month.Low` is the lowest end-of-day balance, earliest day on a tie, past days of the running month included (`planning/forecast_project.go:44`, tracked in the day loop `:674-676`: `if d == 1 || bal < mo.Low.Balance { mo.Low = day }`). It is on the wire as `low {date, balance, state}` (`server/planning_forecast.go:57`, `:92`, `:216`) and typed in the web app (`lib/planning.ts:55`). Planning > Maanden and the Kalender already word it (`lowLine`, `lib/planningMonths.ts:47`, shown only when the low is under the end; `lowText`, `lib/planningText.ts:17`).
- **There is no "high"** anywhere in the forecast. The only "Hoogste" is a client-side figure on Rekening.
- `days` (the daily balances) are returned for **one month only**: the requested one, the running month by default, so Start already receives the running month's days (`PlanAccount.days?`, `lib/planning.ts:101`; docs/api.md "Forecast").
- The buffer states are judged on month ends everywhere else (0.8 decision 14: Start's alerts and the mails look at month ends; "the dip on the 1st stays visible in the Kalender only"). This phase changes nothing there.
- `contribution` (the shared account's required contribution) comes from flows and the start gap, not from the lowest point (`forecast_project.go:703-727`).

## Rules
1. **High on the server** (the only server change): `Month` gets `High Day`, "the highest end-of-day balance of the month, earliest day on a tie", set in the same loop as `Low` (`if d == 1 || bal > mo.High.Balance { mo.High = day }`, strict `>`). On the wire `planMonth` gets `High planLow \`json:"high"\`` (reuse the shape `{date, balance, state}`; add a comment that it is the high); the conversion at `planning_forecast.go:216` fills it. `docs/api.md` "Forecast" lists `high`. In the web types `high?:` is **optional** (as `average?` is), so no existing fixture needs a change; a reader treats a missing `high` as "not known" and shows nothing for it. Nothing else of the engine changes: **every golden stays byte-identical** except a test that compares a whole `Month` or the wire JSON byte for byte, which the builder lists first and gives only the new field.
2. **The range of a month on Start** (web, pure helper `monthRange(p, month, today)` in `lib/planningMonths.ts`):
   - a future month: `low` and `high` from the wire;
   - the **running month**: from **today on**, computed from `p.days` (`date >= today`, today's end-of-day balance included), because what already happened cannot be topped up. If `days` is missing, fall back to the wire `low`/`high` of the whole month.
   - Output `{low: {date, balance}, high: {date, balance}}`.
3. **Top-up** (web, pure helper `topUp(p, today)`): over the running month (from today) and the next months in the answer, in order, take the lowest `low.balance` seen so far. A balance lifts for every later month, so the amounts are **cumulative, not additive** (a later month's low already contains the earlier shortfalls): `toZero = max(0, -lowest)` and `toBuffer = max(0, buffer - lowest)`, with `date` and `month` of the **deepest** low. It also answers **`by`**, the moment the money has to be there (review finding 8: the deepest low can be weeks after the balance first goes under, and a user who reads only "12 jan" tops up too late): the first month of the answer whose low is under the threshold (zero for `toZero`, the buffer for `toBuffer`); in the **running month** the first day from today on whose balance is under the threshold (`p.days`, exact), in a **future month** only that month (the wire has no daily balances for it: no new server field). It answers `null` when `lowest >= buffer`.
4. **Text** (Dutch), one line per account under its chart, only when it applies, coloured by the state it reports:
   - `lowest < 0` (red): "Aanvullen: € 397 voor december om niet onder nul te komen · laagste punt 12 jan" (the money must be in before the first dip, here December's, not before the deepest one); when `by` is a day of the running month: "Aanvullen: € 140 vóór 24 nov om niet onder nul te komen · laagste punt 12 jan";
   - `0 <= lowest < buffer` (warn): "Aanvullen: € 140 voor december om boven je buffer te blijven · laagste punt 12 jan";
   - nothing when the account stays above its buffer. Whole euros (`eur0`), rounded **up** to whole euros so the amount is enough. A shared account gets the same line with the same account-level amount; it is **not** split per member (known limit: the contributions of 0.8 stay what tells members what to pay). An account without a forecast ("Nog geen saldo") gets no line.
5. **Per column** (phone, 375 px, four columns of about 70 px): two small lines under the existing result, `↓ −€ 278` (low) and `↑ € 1.480` (high), whole euros, the low coloured by its own state (`low.state`: `--neg` red, `--warn` buffer, muted otherwise), the high muted. Each has a `title` and an accessible name, "laagste punt −€ 278 op 3 december" and "hoogste punt € 1.480 op 20 december" (the arrows are `aria-hidden`). When the high equals the low (a flat month) show one line only. `chartLabel` (`lib/planning.ts:130`) is extended so the screen-reader sentence of the chart also names the deepest low of the answer.
6. **Not changed:** the bars (still the end balance), the alerts, the notification mails, the buffer judgement, the Planning screens, the contribution maths. Start stays a summary: the whole card is still one link to Planning.

Text sketch of one account (the numbers are illustrative; the lead derives the demo's):
```
● Zichtrekening                                  ┄ Buffer € 900
   ▇▇   ▅▅   ▃▃   ▅▅        (bars: expected end)
   nov    dec    jan    feb
 € 1.207  € 988  € 410  € 735
  +€ 183  −€ 219 −€ 578 +€ 325
 ↓ −€ 120 ↓ −€ 278 ↓ −€ 397 ↓ € 210
 ↑ € 1.480 ↑ € 1.400 ↑ € 980 ↑ € 1.100
 Aanvullen: € 397 voor december om niet onder nul te komen · laagste punt 12 jan
```

## Steps
1. **Sonnet**: engine and wire: `High` in `Month` and the loop, `planMonth.High` and its conversion, `docs/api.md`; engine test (a month with a salary peak: high is the peak day; a flat month: high = low day = day 1; a tie keeps the earlier day); the builder first lists every test that compares a `Month` or the planning JSON byte for byte (`TestForecastDemo`, `planning_forecast_test.go`) and extends only those.
2. **Sonnet**: web types (`high?`), `monthRange` and `topUp` in `lib/planningMonths.ts` with vitest cases: a future month, the running month from today (a past dip is ignored), a missing `days`, cumulative lows (a later month shallower than an earlier one keeps the earlier amount), `toZero` versus `toBuffer`, a high that equals the low, an account that never goes under the buffer (`null`), rounding up, and **two dips** (December −€ 278, January −€ 397: the amount is 397, `by` is December, the deepest low's date is in January; the running month's `by` is an exact day).
3. **Sonnet**: `StartForecast.tsx` and `.fc-*` styles: the two lines per column, the top-up line per account, the accessible names, `chartLabel`; `StartForecast.test.tsx` with a fixture that has a red low, a buffer low and a flat account; check at 375 px that four columns do not overlap (text no wider than the column, `font-size` as `.fc-end`).
4. **Sonnet**: `analysis/screens/start.md` (Komende maanden: low, high, top-up) and `analysis/concepts/forecast.md` ("High"; the top-up definition); never `finance-mockup/`.

## Tests
- Go: the high rule (3 cases above); the existing forecast goldens unchanged.
- vitest: the helpers; `StartForecast.test.tsx` (low and high lines present, the colour classes, the top-up wording for red and for buffer, no line when above the buffer, a shared account has the line, "Nog geen saldo" has none, the accessible names); `api.test.ts` untouched.
- The lead runs the full gate and looks at the demo at 375 px and desktop, light and dark.

## Who builds it
- **Sonnet**: all steps. **Lead derives** (before the phase): the demo's per-month low and high from today (2026-11-18, Bert), the cumulative top-up of the Zichtrekening and the expected text, written into this file's exit paragraph; builders never fit a number to the code.

## Done when
Every column of "Komende maanden" shows its lowest and highest balance, an account that dips below zero (or below its buffer) in the next months says how much to top up and where its lowest point is, the running month ignores days that are already past, and every forecast golden except a test that compares a whole month byte for byte is unchanged.
