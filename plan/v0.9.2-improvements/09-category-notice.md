# 0.9.2-9 · The category notice: partner is told about a merge or delete

| | |
|---|---|
| Version | [0.9.2 Improvements](README.md) |
| Status | built, to verify (written 30 Nov 2026) |
| Size | M |
| Features | IMP-5 |
| Concepts | [category](../../analysis/concepts/category.md), [notification](../../analysis/concepts/notification.md), [user-and-visibility](../../analysis/concepts/user-and-visibility.md) |
| Screens | [start](../../analysis/screens/start.md), [categorieen](../../analysis/screens/categorieen.md) |
| Depends on | [0.9.2-8](08-order-applied-audit.md) (and through it 0.9.2-7: `MergeCategory`, `RemoveCategory`, `CategoryChange`) |
| Who | Opus (steps 1–3: migration, fan-out in the same transaction, alerts, read route, tests), Sonnet (step 4: Start, types, docs) |
| Files | new `server/internal/db/migrations/0024_category_notices.sql`, new `server/internal/db/category_notices_migration_test.go`, `server/internal/ledger/categories.go`, new `ledger/category_notices.go` (+ test), `ledger/alerts.go`, `server/internal/server/categories.go`, `server/joins.go` or `categories.go`, `server/server.go`, `server/categories_test.go`, `server/privacy_test.go`, `docs/api.md`, `web/src/pages/Start.tsx` (+ `Start.test.tsx`), `web/src/lib/api.ts` (+ `api.test.ts`), `web/src/lib/types.ts`, `web/src/test/helpers.tsx` |

**Builder:** use the graphify skill to find dependencies before editing, and the ponytail skill: the smallest change that fully solves the phase.

## Goal
Open question 3 of the design, decided by the user on 30 Nov 2026: when someone **merges or deletes** a category, every other user gets a notice on Start ("Bert heeft Poes samengevoegd met Huisdieren") that they can dismiss. In-app only in 0.9.2, names only, never counts.

## What exists (read 30 Nov 2026)
- Nothing tells the other users about a tree change; `category_removed` is only in the audit log (`server/categories.go:80`).
- The existing notice path is for accounts: `account_notices` (`0013_lifecycle_notices.sql`: `type` has a `CHECK` list, `account_id`, `actor_id`, `actor_name`, `read_at`), written by the lifecycle code (`ledger/lifecycle.go:106-114`, `:187-190`), read by `noticeAlerts` (`ledger/joins.go:130-193`), which only lets a notice through when its type is `deleted` or the viewer still holds its account (`:139`), and shown as alerts: `Alert.NoticeID` (`ledger/alerts.go:10-23`), `Alerts` merges the lists (`:53`, `:137`, `:143`). `POST /api/notices/{id}/read` marks one read (`server/server.go:191`, `server/joins.go:55-65`, `ReadNotice` `ledger/joins.go:196`), message `msgNoticeNotFound` = "Melding niet gevonden.".
- The web shows a stored notice with a close button: `AlertRow` calls `api.readNotice(id)` (`web/src/pages/Start.tsx:102-115`), the icon comes from `alertIcon` (`:68-74`), the `Alert` type is `lib/types.ts:740-752`, `readNotice` is `lib/api.ts:324-325`; `Start.test.tsx:300-309` and `test/helpers.tsx:565` cover it.
- The `notify` package has typed push and e-mail notifications with preferences (`notify/types.go:12-24`, the `Types` table below it); none exists for categories.
- Users are rows of `users`; deleting one cascades its `user_id` rows (`lifecycle.go:279-289`, `0013`).

## Rules
- **Who and when** (lead): every **other** user of the installation (the tree is global, `user_id <> actor`), at the moment of a **merge** or a **delete**, in the same transaction as the change, so a rolled-back change tells nobody. Archive, restore, move, copy, rename and reorder send nothing: they are visible in the tree and reversible. No push and no e-mail in 0.9.2 (known limit; follow-up: a `notify` type in the group Gedeeld with its preference and a `category:<notice id>` dedupe key).
- **Storage** (lead: smallest storage, justified): a **new table**, migration 0024 (the next number after 0023; if another 0.9.2 phase took it, the next free one, `db_test.go` only wants increasing versions, gaps allowed):
  `category_notices (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE, actor_id INTEGER REFERENCES users (id) ON DELETE SET NULL, actor_name TEXT NOT NULL, action TEXT NOT NULL CHECK (action IN ('merged', 'deleted')), name TEXT NOT NULL, into_name TEXT, created_at TEXT NOT NULL, read_at TEXT)` and `CREATE INDEX category_notices_user ON category_notices (user_id, read_at)`. No foreign key to `categories`: the category is gone, the row keeps its **names** as they were. Why not `account_notices`: its `CHECK` on `type` cannot take a new value without rebuilding the table, as 0013 did (every row rewritten), and `noticeAlerts` filters by account membership, which a category notice does not have. A `CREATE TABLE` touches no existing row and no foreign key, so the cascade hazard of `0010_category_tint.sql:1-8` does not apply. Header comment says what each column means.
- **Fan-out**: `noteCategoryChange(ctx, tx, actor, change, now)` in `ledger/category_notices.go`: `INSERT … SELECT u.id, a.id, a.display_name, … FROM users u, users a WHERE a.id = ?actor AND u.id <> a.id`, then `DELETE FROM category_notices WHERE created_at < now − 60 days` (the only retention; one statement). `MergeCategory` and `RemoveCategory` (0.9.2-7) take `now time.Time` and call it last, from the `CategoryChange{Action, Name, Into}` they already build; `Name` and `Into` are the names read before the rows went. `RemoveUser` needs no change: the `user_id` cascade removes the notices, `actor_name` keeps a deleted actor's name for the others.
- **Alerts**: `categoryNoticeAlerts(ctx, viewer)` returns the viewer's unread rows as `Alert{Type: "category", NoticeID, Href: "/categorieen"}`, `warn` for a delete (rules and budget are gone) and `ok` for a merge, appended to the existing lists in `Alerts`. Texts, Dutch, **names only** (the actor as stored, "Iemand" when empty):
  - merge: title "<actor> heeft <name> samengevoegd met <into>", note "Wat bij <name> stond, staat nu bij <into>";
  - delete with a target: title "<actor> heeft <name> verwijderd", note "Transacties staan nu bij <into> · regels en budget van <name> zijn weg";
  - delete to nothing: same title, note "Transacties staan bij Te categoriseren · regels en budget van <name> zijn weg".
  No number of transactions, rules, accounts or euros appears anywhere, in the text or in the row.
- **Read**: `POST /api/category-notices/{id}/read` → `204`, marks the row read for the viewer (`COALESCE(read_at, now)`), a row of another user or an unknown id `404` "Melding niet gevonden." (as `ReadNotice`). A separate route because ids of two tables must not share `POST /api/notices/{id}/read`; the web picks the call by `alert.type`.
- **Privacy**: the actor never gets their own notice; a user sees only their own rows; the text carries category names (shared by design) and the actor's display name (every user already sees names of the people they share with; here the stored name is shown to users who may share no account with the actor: they are all members of the one installation, so the name is no new disclosure, to confirm in the privacy review).

## Steps
1. **Opus**: migration 0024 and `category_notices_migration_test.go` (a 0.9.2 database migrates after a backup with every existing table untouched, the table is empty, a second run applies nothing, the `CHECK` and the cascade on user delete hold).
2. **Opus**: `ledger/category_notices.go` (`noteCategoryChange`, `categoryNoticeAlerts`, `ReadCategoryNotice`), the `now` parameter and the call at the end of `MergeCategory` and `RemoveCategory` (same transaction), `Alerts` appends the lists.
3. **Opus**: the route and handler, tests below, `privacy_test.go` row (`own`: "WHERE id = ? AND user_id = viewer"; probe: Bert reads Partner's notice `404`), `docs/api.md` ("Categories": what a merge or delete does besides; "Alerts": type `category`; the new route; known limit no push or e-mail).
4. **Sonnet**: web: `Alert.type` adds `'category'` (`types.ts`), `api.readCategoryNotice(id)`, `Start.tsx` dismiss calls it when `a.type === 'category'` and `alertIcon` returns `'tag'`, `api.test.ts`, `helpers.tsx` stub, `Start.test.tsx` cases.

## Tests
- **Identity**: every golden of 0.9.2-6 (a database without merges is unchanged); `GET /api/alerts` for the demo users is byte-identical when no category notice exists; `TestPrivacySentinels`.
- **Fan-out**: Partner merges two categories → Bert's alerts hold exactly one `Type "category"`, `ok`, with the title and note above, Partner's own alerts none; Bert deletes with a target and with `none` → Partner's alert is `warn` with the right note; a deleted branch (a top with subs) names the top only; a third user also gets it.
- **Names only**: the title and note equal the expected strings for category names without digits (so no count can hide in them); the row holds no number besides ids and timestamps; a merge in which Partner had 40 rows moves no number into Bert's text.
- **Atomic**: a failure on the last step (the trigger pattern of `TestRemoveCategory`) leaves no notice; a refused merge (other type) leaves none.
- **Read and retention**: reading marks only the viewer's row; a repeated read is `204`; another user's id is `404`; a notice older than 60 days is gone after the next insert; deleting the actor user keeps the others' notices with the stored name; deleting the recipient removes theirs.
- **Web**: the alert shows, its close button calls `readCategoryNotice` (not `readNotice`), then `refreshShell`; the icon is the tag; an error toasts as for account notices.
- **Moves**: `TestMergeCategory` and `TestRemoveCategory` of 0.9.2-7 gain cases; no existing assertion changes.

## Who builds it
- **Opus**: steps 1–3 (migration, transactional fan-out inside the merge and delete, privacy).
- **Sonnet**: step 4.

## Done when
Merging or deleting a category puts one dismissible, names-only notice on every other user's Start, written in the same transaction as the change, with no existing table rebuilt, no push or e-mail, and every golden unchanged.
