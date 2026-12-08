# 0.9.2-8 · Category order, rule "applied" count, audit events

| | |
|---|---|
| Version | [0.9.2 Improvements](README.md) |
| Status | built, to verify (written 30 Nov 2026) |
| Size | S |
| Features | IMP-5 |
| Concepts | [category](../../analysis/concepts/category.md), [categorisation-rule](../../analysis/concepts/categorisation-rule.md), [user-and-visibility](../../analysis/concepts/user-and-visibility.md) |
| Screens | [categorieen](../../analysis/screens/categorieen.md) |
| Depends on | [0.9.2-7](07-merge-move-delete.md) (the merge route and `CategoryChange`; 0.9.2-6 for the archive PATCH) |
| Who | Sonnet |
| Files | `server/internal/ledger/categories.go` (+ test), `ledger/rules.go` (+ `rules_test` cases in `categories_test.go`), `server/internal/auth/auth.go`, `server/internal/server/categories.go`, `server/server.go`, `server/categories_test.go`, `server/rules_test.go`, `server/privacy_test.go`, `docs/api.md`, `web/src/lib/api.ts` (+ `api.test.ts`), `web/src/lib/types.ts`, `web/src/test/helpers.tsx` |

**Builder:** use the graphify skill to find dependencies before editing, and the ponytail skill: the smallest change that fully solves the phase.

## Goal
Three small server pieces the screens need: the design's **Volgorde** mode saves a new order of categories (`sort_order` has no way to change today); the category detail shows **"N× toegepast"** per rule; and the archive, merge and move actions get **audit-log** lines like the removal has.

## What exists (read 30 Nov 2026)
- The order of the tree is `sort_order` per sibling set (tops: all tops, subs: one parent), set only when a category is created (`ledger/categories.go:348-350`) or moved (`:436-439`); `Categories` sorts by type, `sort_order`, id (`:136-138`). No route changes it. The model to copy is the rule order: `PUT /api/rules/order` (`server/server.go:230`, `putRulesOrder` `server/categories.go:175-189`, `ReorderRules` `ledger/rules.go:481-530`, answer = the list, a stale list is `400` "De lijst met regels is veranderd. Laad ze opnieuw.").
- `RuleView` (`ledger/rules.go:22-35`) has `priority`, `accountId`, `categoryId`, `permission` and no count; rules are listed by `visibleRules` (the viewer's user rules and the rules of accounts the viewer holds, `:52-56`, `rulesOf` `:99-114`, handler `listRules` `server/categories.go:84-91`). Which transactions a rule categorised is stored as `transactions.rule_id` (`0001_init.sql`, set by `categorise.Assign`, cleared by a manual pick).
- Audit: `s.audit(r, event, user, detail)` (`server/signin.go:120-124`), the events are constants in `auth/auth.go:44-66`; only `category_removed` exists for categories (`server/categories.go:80`). `docs/api.md` "Audit log" (line 365) lists the events and says that rules, categories set by hand, notes and splits are not logged.
- Web: `api.rules` (`web/src/lib/api.ts:307`), `Rule` (`lib/types.ts:363-379`), `reorderRules` for the rule order.

## Rules
- **`PUT /api/categories/order`**, body `{"parentId": <top id> | null, "type": "expense" | "income", "ids": [..]}` (`type` only with `parentId: null`, else `400` "De gegevens kloppen niet."). `ids` must be exactly the **live** siblings of that set (the tops of that type, or the live subs of that top), each once: anything else is `400` "De lijst met categorieën is veranderd. Laad ze opnieuw." They get `sort_order` 1…n in that order; archived siblings (0.9.2-6) follow as n+1… in their old relative order, so a restored category lands after the live ones. One transaction; answers `200` with `GET /api/categories` (the viewer's counts). Any signed-in user may call it, for everyone (the tree is shared); no audit line (an order is not an event). At most 500 ids (`400` "Er zijn te veel categorieën om te ordenen.").
- **`GET /api/rules?applied=1`** (opt-in, like `average=1` of 0.9.1-4; any other value is ignored): every rule also carries `"applied"`, the number of the viewer's own transactions, on accounts the viewer holds, whose `rule_id` is that rule (rows a person re-categorised by hand no longer count). One grouped query on `transactions` joined to the viewer's `account_access`, merged in Go; never a count per rule. The field is a pointer with `omitempty`, so without the flag the answer is byte for byte what it was and with it `0` is present. A user rule counts rows on the viewer's personal accounts, an account rule the rows of its account; nothing of another user's accounts ever enters (a rule the viewer sees sits on an account the viewer holds, or is the viewer's own).
- **Audit events** (ids only, never counts or names): `category_merged` (`category=<id> into=<id>`), `category_archived` and `category_unarchived` (`category=<id>`), `category_moved` (`category=<id> parent=<id|none>`; written when a `PATCH` names `parentId`, which the editors send only for a real move). The handlers of the 0.9.2-6 and 0.9.2-7 routes get their one `s.audit` line here, using the `CategoryChange` of 0.9.2-7 for the merge. `category_removed` keeps its detail. A failed audit write is logged, never an error of the request (the existing `s.audit`). `docs/api.md` "Audit log" lists the four new events and still says renames, recolouring and ordering are not logged.
- **No other change**: `GET /api/rules` without the flag, the rule order, the tree order of existing data (migration none) stay as they are.

## Steps
1. **Sonnet**: `ReorderCategories` in `ledger/categories.go` and its route and handler (copy `putRulesOrder`); `RuleView.Applied` with the grouped count and the `applied=1` branch of `listRules`.
2. **Sonnet**: the four audit constants and the `s.audit` lines in the merge handler and in `patchCategory` (archived, unarchived, moved).
3. **Sonnet**: web: `api.reorderCategories(body)`, `api.rules(applied?)` (`?applied=1`), `Rule.applied?: number` (optional, no fixture changes), `api.test.ts` cases; `docs/api.md` ("Categories": the order route; "Rules": the flag; "Audit log"); `privacy_test.go` rows: new `PUT /api/categories/order` (`shared-tree`; probes: Partner reorders, a stale list `400`), and the `GET /api/rules` row gains a probe with `?applied=1`.

## Tests
- **Identity**: `GET /api/rules` without the flag is byte-identical (the existing rules tests); every golden of 0.9.2-6 holds; no migration.
- **Order**: demo tops reordered (expense and income separately); subs of one parent; a list with a missing, extra or duplicate id, or of another parent, is `400`; an archived sibling keeps its place after the live ones and returns there after restore; Partner's reorder shows in Bert's list; counts in the answer are the viewer's.
- **Applied**: a rule that categorised two of Bert's rows and one of Partner's personal rows reads `2` for Bert and, for Partner's own copy of the same shape, only Partner's; an account rule on the shared account counts its rows for both members; a manual re-pick lowers the count; without the flag no `applied` key.
- **Audit**: one `audit_log` row per merge, archive, restore and move with exactly the detail above and `user_id` the actor; a plain rename writes none.
- **Moves**: none of the existing tests change.

## Who builds it
- **Sonnet**: all steps (copies of the rule-order pattern and an opt-in count; no money logic).

## Done when
The web app can save a category order, read how often each rule applied, and every archive, restore, merge and move is in the audit log, with every default response byte-identical.
