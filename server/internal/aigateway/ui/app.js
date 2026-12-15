"use strict";

// Every piece of text from the log goes into the page through textContent (see el):
// counterparties and communications can be written by strangers. Nothing here builds
// HTML from a string. All URLs are relative: Ingress serves the page under a base path.

// The styles live here and not in the page: the page's CSP (style-src 'self') refuses
// an inline style block, and the add-on serves no stylesheet file. A constructed
// stylesheet set from our own script is not blocked.
const css = `
:root {
  color-scheme: light dark;
  --bg: #f4f5f7; --card: #ffffff; --text: #1c2330; --muted: #5b6574; --line: #d9dde4;
  --btn: #1d5fd1; --btntext: #ffffff; --focus: #1d5fd1;
  --ok: #17663a; --okbg: #e3f3e8; --warn: #8a5300; --warnbg: #fbefd5;
  --bad: #a32020; --badbg: #fbe4e4; --nonebg: #e8eaee;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #111418; --card: #1b2028; --text: #e6e9ee; --muted: #9aa4b2; --line: #2e3541;
    --btn: #7ab0ff; --btntext: #0b1220; --focus: #7ab0ff;
    --ok: #7fd9a0; --okbg: #173325; --warn: #f0c46a; --warnbg: #3a2d12;
    --bad: #ff9a9a; --badbg: #3b1b1b; --nonebg: #262c36;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text);
  font: 15px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
h1 { font-size: 1.15rem; margin: 0; }
h2 { font-size: 1rem; margin: 1.25rem 0 .2rem; }
p { margin: .2rem 0 .75rem; }
.muted { color: var(--muted); }
.top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  gap: .5rem 1rem; padding: .7rem 1rem; background: var(--card); border-bottom: 1px solid var(--line); }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem .75rem; font-size: .85rem; }
main { max-width: 64rem; margin: 0 auto; padding: 1rem; }
button { font: inherit; min-height: 2.25rem; padding: .35rem .9rem; border: 0; border-radius: .45rem;
  background: var(--btn); color: var(--btntext); cursor: pointer; }
button:hover { filter: brightness(1.1); }
:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.notice { padding: .5rem .75rem; border-radius: .45rem; background: var(--warnbg); color: var(--warn); }
.notice:empty { display: none; }

.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(9.5rem, 1fr)); gap: .75rem; }
.tile { background: var(--card); border: 1px solid var(--line); border-radius: .6rem; padding: .65rem .8rem; min-width: 0; }
.tile.wide { grid-column: 1 / -1; }
.label { color: var(--muted); font-size: .8rem; }
.value { font-size: 1.3rem; font-weight: 600; margin-top: .1rem; overflow-wrap: anywhere; }
.sub { color: var(--muted); font-size: .8rem; }
.chips { display: flex; flex-wrap: wrap; gap: .4rem; margin-top: .4rem; }
.chip { padding: .15rem .6rem; border-radius: 99px; font-size: .82rem; background: var(--nonebg); color: var(--muted); }
.chip.on.ok, .badge.ok { background: var(--okbg); color: var(--ok); }
.chip.on.warn, .badge.warn { background: var(--warnbg); color: var(--warn); }
.chip.on.bad, .badge.bad { background: var(--badbg); color: var(--bad); }
.chip.on.none, .badge.none { background: var(--nonebg); color: var(--muted); }

.card { background: var(--card); border: 1px solid var(--line); border-radius: .6rem; margin-bottom: .75rem; overflow: hidden; }
.card > header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  gap: .25rem .75rem; padding: .5rem .8rem; border-bottom: 1px solid var(--line); color: var(--muted); font-size: .85rem; }
.badge { padding: .1rem .6rem; border-radius: 99px; font-size: .78rem; font-weight: 600; }
.qa { display: grid; grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr)); gap: 1px; background: var(--line); }
.qa > div { background: var(--card); padding: .65rem .8rem; min-width: 0; }
.k { color: var(--muted); font-size: .75rem; text-transform: uppercase; letter-spacing: .04em; margin-bottom: .2rem; }
.big { font-weight: 600; overflow-wrap: anywhere; }
.text { overflow-wrap: anywhere; white-space: pre-wrap; }
.small { font-size: .82rem; }
.off { margin: 0; padding: .65rem .8rem; color: var(--muted); }
.foot { display: flex; flex-wrap: wrap; gap: .2rem 1rem; padding: .45rem .8rem; border-top: 1px solid var(--line);
  color: var(--muted); font-size: .8rem; overflow-wrap: anywhere; }
`;
const sheet = new CSSStyleSheet();
sheet.replaceSync(css);
document.adoptedStyleSheets = [sheet];

const DASH = "–";
const nf = new Intl.NumberFormat("nl-BE");
const oneDecimal = new Intl.NumberFormat("nl-BE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const timeFormat = new Intl.DateTimeFormat("nl-BE", {
  day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

// What each outcome is called, how it looks, and what the answer side of a card says.
const OUTCOMES = {
  answered: { label: "Antwoord", tone: "ok" },
  none: { label: "Geen categorie", tone: "none", answer: "Het model koos geen categorie." },
  rejected: { label: "Afgewezen antwoord", tone: "warn",
    answer: "Het antwoord was geen categorie van de lijst en is genegeerd." },
  daily_limit: { label: "Dagelijkse limiet", tone: "warn", answer: "Niet gevraagd: de dagelijkse limiet is bereikt." },
  provider_error: { label: "Fout bij aanbieder", tone: "bad", answer: "De aanbieder gaf geen bruikbaar antwoord." },
  timeout: { label: "Time-out", tone: "bad", answer: "De aanbieder antwoordde niet op tijd." },
};
// Refused requests are counted, never listed.
const COUNTED = {
  auth_failed: { label: "Verkeerd geheim (401)", tone: "warn" },
  bad_request: { label: "Ongeldige vraag (400)", tone: "warn" },
};
const DIRECTIONS = { in: "Ontvangen", out: "Betaald" };

// el makes an element; text, when given, goes in as text and never as markup.
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = text;
  return n;
}

function ms(n) {
  return n < 1000 ? nf.format(n) + " ms" : oneDecimal.format(n / 1000) + " s";
}

function when(iso) {
  const d = new Date(iso);
  return isNaN(d) ? DASH : timeFormat.format(d);
}

function tile(label, value, sub) {
  const t = el("div", "tile");
  t.append(el("div", "label", label), el("div", "value", value));
  if (sub) t.append(el("div", "sub", sub));
  return t;
}

function renderStats(s) {
  const counts = s.counts || {};
  const tiles = [
    tile("Vragen vandaag", nf.format(s.callsToday) + " / " + nf.format(s.dailyCap), "aan de aanbieder, limiet per dag"),
    tile("Gemiddelde duur", s.calls ? ms(s.avgMillis) : DASH, nf.format(s.calls) + " vragen sinds de start"),
    tile("Traagste", s.calls ? ms(s.maxMillis) : DASH, "sinds de start"),
    tile("Tokens", nf.format(s.tokensIn) + " in / " + nf.format(s.tokensOut) + " uit",
      s.noUsage ? nf.format(s.noUsage) + (s.noUsage === 1 ? " antwoord" : " antwoorden") + " zonder tokengegevens" : "sinds de start"),
  ];
  const outcomes = el("div", "tile wide");
  outcomes.append(el("div", "label", "Uitkomsten sinds de start"));
  const chips = el("div", "chips");
  for (const [key, o] of [...Object.entries(OUTCOMES), ...Object.entries(COUNTED)]) {
    const n = counts[key] || 0;
    chips.append(el("span", "chip " + (n ? "on " + o.tone : ""), o.label + " " + nf.format(n)));
  }
  outcomes.append(chips);
  tiles.push(outcomes);
  return tiles;
}

function renderAnswer(e, o) {
  const a = el("div");
  a.append(el("div", "k", "Antwoord"));
  if (e.outcome === "answered") {
    a.append(el("div", "big", e.answerPath || DASH), el("div", "muted small", "categorie " + (e.answerId || DASH)));
  } else {
    a.append(el("div", "text", o.answer || DASH));
  }
  return a;
}

function renderQuestion(e) {
  const q = el("div");
  const n = e.candidates || 0;
  q.append(el("div", "k", "Vraag"), el("div", "big", e.counterparty || DASH));
  q.append(el("div", e.communication ? "text" : "text muted", e.communication || "geen mededeling"));
  q.append(el("div", "muted small", n + (n === 1 ? " categorie" : " categorieën") + " aangeboden"));
  return q;
}

function renderCard(e, showText) {
  const o = OUTCOMES[e.outcome] || { label: String(e.outcome), tone: "none" };
  const card = el("article", "card");
  const head = el("header");
  head.append(el("span", null, when(e.at) + " · " + (DIRECTIONS[e.direction] || DASH)), el("span", "badge " + o.tone, o.label));
  card.append(head);
  if (showText) {
    const qa = el("div", "qa");
    qa.append(renderQuestion(e), renderAnswer(e, o));
    card.append(qa);
  } else {
    card.append(el("p", "off", "Tekst staat uit (show_requests)"));
  }

  const hasTokens = e.tokensIn != null || e.tokensOut != null;
  const tokens = hasTokens
    ? (e.tokensIn != null ? nf.format(e.tokensIn) : DASH) + " in / " + (e.tokensOut != null ? nf.format(e.tokensOut) : DASH) + " uit"
    : DASH;
  const foot = el("footer", "foot");
  foot.append(
    el("span", null, "model " + (e.model || DASH)),
    el("span", null, "tokens " + tokens),
    el("span", null, "duur " + (e.outcome === "daily_limit" ? DASH : ms(e.millis || 0))),
  );
  card.append(foot);
  return card;
}

function render(data) {
  document.getElementById("stats").replaceChildren(...renderStats(data.stats));
  const entries = data.entries || [];
  document.getElementById("list").replaceChildren(
    ...(entries.length
      ? entries.map((e) => renderCard(e, data.showText))
      : [el("p", "muted", "Nog geen vragen sinds de add-on startte.")]),
  );
}

async function load() {
  const notice = document.getElementById("notice");
  try {
    const r = await fetch("./api/log", { cache: "no-store" });
    if (!r.ok) throw new Error("status " + r.status);
    render(await r.json());
    notice.textContent = "";
    document.getElementById("updated").textContent = "Bijgewerkt om " + new Date().toLocaleTimeString("nl-BE");
  } catch (err) {
    notice.textContent = "Vernieuwen mislukt (" + err.message + "). Het volgende lukt misschien wel.";
  }
}

document.getElementById("refresh").addEventListener("click", load);
// While the page is open it refreshes every 10 seconds, and at once when it comes back into view.
setInterval(() => { if (!document.hidden) load(); }, 10000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
load();
