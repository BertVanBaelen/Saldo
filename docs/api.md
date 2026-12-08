# Saldo API (version 0.2)

The web app talks to the Go server over JSON under `/api`. This file is the contract between `server/` and `web/`; change both together.

## Conventions
- **Money** is an integer number of **cents** (`int64` in Go, `number` in TypeScript), never a float. `amount < 0` is money going out.
- **Dates** are `YYYY-MM-DD` strings in Europe/Brussels; timestamps are RFC 3339 with offset.
- **IBANs** are always masked in responses: `BE68 •••• •••• 4821`; `null` when an account has no IBAN.
- Errors: HTTP status plus `{"error": {"code": "not_found", "message": "Dutch text for the user"}}`. Codes: `invalid` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409, 0.6-5: a contribution sender already claimed), `method_not_allowed` (405), `too_large` (413), `unsupported_media_type` (415), `rate_limited` (429), `internal` (500), `unavailable` (503).
- Request bodies are JSON objects sent with `Content-Type: application/json` (anything else answers `415`); unknown fields answer `400`. The one exception is the CSV upload: `POST /api/imports/preview` and `POST /api/imports` take `multipart/form-data` (see "CSV import").
- Every financial query is scoped to the **viewer** through `account_access` (analysis 2, 8). A resource the viewer cannot see answers `404`, never `403`, so nothing leaks.
- The viewer is the signed-in user of the device cookie (see "Sign-in" below). In **demo mode** (`SALDO_DEMO=1`) the server seeds the demo story and acts as Bert without signing in. Every `/api` route except health and the public sign-in routes answers `401` without a viewer.

## Endpoints

### `GET /api/health`
`200 {"status": "ok", "version": "0.9.2", "demo": true}`. Also served as `GET /healthz` for the Home Assistant watchdog.

### `GET /api/me`
```json
{
  "user": { "id": 1, "name": "Bert", "email": "bert@jouw-domein.be", "role": "admin", "initial": "B" },
  "preferences": { "scope": "alles", "theme": "system" },
  "today": "2026-11-18"
}
```
`role` is `admin` or `user`. `today` is the server's date (in demo mode the demo date, 18 November 2026).

### `PUT /api/me/preferences`
Body `{"scope": "alles" | "persoonlijk" | "gedeeld"}` and/or `{"theme": "system" | "light" | "dark"}`. Answers the new preferences.

### `GET /api/accounts`
Every account the viewer can see.
```json
[
  {
    "id": 1,
    "name": "Zichtrekening",
    "type": "current",
    "source": "bank",
    "kind": "personal",
    "iban": "BE68 •••• •••• 4821",
    "colour": "green",
    "buffer": 90000,
    "balance": 196882,
    "balanceDate": "2026-11-18",
    "state": "ok",
    "bank": "Argenta",
    "lastSync": "2026-11-18T04:02:00+01:00",
    "syncStatus": "ok",
    "syncError": null,
    "lastAttempt": "2026-11-18T04:02:00+01:00",
    "syncReport": {
      "at": "2026-11-18T04:02:00+01:00",
      "from": "2026-11-02",
      "fetched": 12,
      "added": 0,
      "newest": "2026-11-18",
      "balanceDate": "2026-11-18",
      "idTail": "a3f9"
    },
    "permission": "edit",
    "role": "manager",
    "members": [],
    "convertibleRules": 0,
    "sourceRole": "primary",
    "carriedBy": {"name": "Bert", "me": true},
    "viaReserve": false,
    "invitations": []
  }
]
```
- `type`: `current` | `savings`. `source`: `bank` | `manual`. `kind`: `personal` | `shared` (0.8-0b: the account is declared shared with `PATCH /api/accounts/{id}`, or it has more than one member; a flagged account stays `shared` while it has one member).
- `colour`: one of `green`, `violet`, `blue`, `teal`, `orange`, `pink`, `yellow`, `gray`.
- `buffer`: cents, current accounts only (`0` for savings).
- `state` (current accounts only, else `null`): `ok` (balance ≥ buffer), `buffer` (0 ≤ balance < buffer), `neg` (balance < 0).
- `lastSync`, `syncStatus` (`ok` | `stale` | `failed` | `unlinked`) and `bank` only for `source: bank`, else `null`; `balanceDate` is the date of the latest balance (for manual accounts the last manual update; `null` while there is none, with `balance: 0`). `unlinked`: a bank account whose link was removed with "keep history" (no source, nothing syncs it, `lastSync: null`, no bank alerts); linking the IBAN again re-attaches it.
- `syncError` (only while `syncStatus` is `failed`, else `null`) is the code of the last failed sync of this account, never an error text: `not_shared` (the last consent did not include the account: authorise again and tick it), `store_failed` (the fetch worked but storing it failed; the cause is in the server log), `session_expired`, `timeout`, `http_<status>` or the provider's own code in capitals (`ASPSP_ERROR`). `lastAttempt` is when the bank was last asked for the account through any of its links (ISO time, `null` for manual accounts). Every member sees `syncStatus` and `lastAttempt`; `syncError` only when the failing link is the viewer's own (0.6-1d): another member's error code is never shown, that member sees `null` with `syncStatus: failed`.
- `syncReport` (0.6-0, bank accounts only; `null` for manual and unlinked accounts and before the first successful sync after the upgrade) says what the last **successful** sync of the account asked the bank for and what Saldo kept, so a silent sync can be told from a broken one without logs. `at` is that sync's time; `from` the first date asked (`null` = the longest history the bank gives); `fetched` the transactions the bank returned; `added` those that were new to Saldo (`fetched: 0` is the bank's side, `fetched: 20, added: 0` is storing or dedupe); `newest` the newest booking date returned (`null` without rows; a pending row counts on its value date); `balanceDate` the date of the balance stored (`null` when the bank gave none); `idTail` the last 4 characters of the provider's account id that was fetched (two accounts of one link must differ). A failed sync leaves the old report in place. When an account has several sources, the report is its carrier's (see `carriedBy`). Every member of a shared account sees it. The server also logs one INFO line `bank sync account` per account per sync (`connection`, `account`, `from`, `fetched`, `added`, `newest`).
- `permission`: `read` | `edit`; `role`: `manager` | `member` (the viewer's own).
- `members` (shared accounts): `[{"userId": 2, "name": "Partner", "initial": "P", "role": "member", "permission": "edit", "me": false, "joinedAt": "2026-06-05T21:00:00+02:00"}]`, including the viewer with `"me": true`, oldest member first; `[]` for personal accounts. `joinedAt` is an ISO time in Brussels (0.6-1b, with `userId`). A member sees this of the co-holders of that account only, nothing else about them.
- `sourceRole`, `carriedBy`, `viaReserve` (0.6-1d, always present). `sourceRole` is the role of the viewer's own link on this account: `"primary"`, `"reserve"` (a fallback) or `null` (no link of the viewer feeds it, and for manual and unlinked accounts). `carriedBy` is whose link fetches the account now, `{"name": "<display name>", "me": <the viewer's own link>}`, or `null` (manual, unlinked, or no link can). `viaReserve` is `true` while a fallback carries it, else `false`. For an account with more than one link, `syncStatus`, `lastSync`, `syncError` and `syncReport` are the carrier's: an idle fallback, or a fallback whose own row failed (`not_shared`, a broken consent), never makes the account `stale` or `failed` and raises no account alert; its owner sees that failure only on their own connection (`GET /api/connections`, `GET /api/sync`, connection alerts and mails, which go to the owner only), other members never. See "Primary and fallback sources" for which link carries.
- `convertibleRules` (0.6-1a, always present): for the manager of a shared account, the number of the manager's user rules that have no equal rule of this account yet (equal: the same conditions and category, priority aside). A user rule only applies to an account with one member, so these no longer categorise this account; `POST /api/accounts/{id}/convert-rules` copies them. `0` for everyone else and for personal accounts.
- `invitations` (0.8-0b, always present): for the account's manager, the open invitations of the account, oldest first, `[{"id": 7, "userId": 2, "name": "Partner", "createdAt": "2026-11-18T20:00:00+01:00"}]` (invitations older than 30 days are not listed); `[]` for everyone else. See "Invitations".

### `POST /api/accounts/{id}/convert-rules` (0.6-1a)
Manager of a shared account only. Copies the viewer's user rules counted in `convertibleRules` as rules of this account (same conditions, category and priority, in one database transaction) and answers `200 {"converted": 3}`; running it again converts `0`. The user rules stay, for the viewer's personal accounts. It does not apply them: `POST /api/rules/apply` does. A hidden account `404`, a member `403 forbidden`, a personal account (one member) `400 invalid`, more than 200 rules on the account `400 invalid`.

### `PATCH /api/accounts/{id}`
Body with any of `name` (1–40 characters), `colour`, `buffer` (cents, ≥ 0, multiple of 100, current accounts only), `iban` (manual accounts only, `""` removes it; a bank account answers `400`) and `shared` (0.8-0b, boolean, below). The account's **manager** only (0.6-1b; the single member of a personal account is its manager): a read-only member gets `403` "Je mag deze rekening alleen bekijken.", a member with `edit` `403` "Alleen de beheerder kan dit wijzigen.". Answers the updated account. Validation errors answer `400` with a Dutch message.

### `PATCH /api/accounts/{id}/members/{userId}` (0.6-1b)
Body `{"permission": "read" | "edit"}`. The account's manager sets a member's permission; answers `200` with the account as one item of `GET /api/accounts`. Checked in this order: an account the viewer cannot see `404`; a viewer who is not its manager `403 forbidden` "Alleen de beheerder kan dit wijzigen."; a user who is not a member of it (or a bad `userId`) `404`; the manager's own row `400 invalid` "De beheerder kan niet op Alleen lezen gezet worden." (the manager always edits); another permission `400 invalid` "Kies Lezen of Bewerken.". Audit-logged (`member_permission`: account, user and the new permission).

### Who may write (0.6-1b)
Every write needs `permission: edit` on the account it changes, checked by one helper (`ledger.access.edit`; the manager always has `edit`): a transaction's category and note, apply to similar, split and unsplit, the rules of an account (create, change, delete, apply one), imports into an account, their undo and reapply-categories, a manual account's balance, claiming and removing a contribution sender (0.6-5). A read-only member gets `403 forbidden` "Je mag deze rekening alleen bekijken.", someone without access `404`, and nothing is written. The account itself (name, colour, buffer, IBAN), its members' permissions, the contribution shares, converting rules and deleting it are the manager's (`403` "Alleen de beheerder kan dit wijzigen." for a member; convert-rules keeps its own message). Routes without an account (`POST /api/rules/apply`, `PUT /api/rules/order`, the suggestions and the backfill) only act on the accounts the viewer may edit, so on a read-only account they change nothing and answer as usual. Reads stay open to every member. A user rule stays its user's.

### `POST /api/accounts` (0.3-4)
Creates a **manual account**: a savings account or a current account without a bank link. Body `{"name": "Spaarpot", "type": "savings" | "current", "colour": "orange", "buffer": 50000, "iban": "BE83 3630 1234 5615", "balance": 1250000}`; only `name` and `type` are required (`colour` defaults to `green`, `buffer` to 0 and is for `current` only, a multiple of 100). `iban` is optional and checked (shape and check digits); it only recognises transfers to this account (the `transfer` flag of transactions), it never matches, groups or joins a bank account, and several users may register the same one. `balance` (cents) is stored as today's manual balance. The account is private to its creator (`role: manager`, `permission: edit`; never shared in v1). Answers `201` with the account as in `GET /api/accounts`, IBAN masked.

### `PUT /api/accounts/{id}/balance` (0.3-4)
Body `{"balance": 1275000, "date": "2026-11-18"}`; `date` is optional (default today, never in the future). Manual accounts only (a bank account answers `400`); needs `permission: edit` (`403`). One balance per account and day: a second update of the same day replaces it. Answers the account.

### `GET /api/accounts/{id}/balances` (0.3-4)
The balance history, oldest first, one point per date: `[{"date": "2026-10-02", "balance": 1200000, "origin": "manual"}]` (`origin`: `bank` | `manual`; a manual balance wins over the bank's on the same date). `[]` without history. An account the viewer cannot see answers `404`.

### `DELETE /api/accounts/{id}[?confirm=<account name>]` (0.3-4, 0.6-1c)
Deletes an account for everyone, with its transactions, splits, balances, sources, join offers and notices; `204`. The members' connections keep their other accounts. Only its manager: a member gets `403` "Alleen de beheerder kan dit wijzigen.", someone without access `404`.
- **One member**: a manual account goes without confirmation (as in 0.3-4); a bank account answers `400 invalid` "Een bankrekening verwijder je door haar koppeling te verwijderen." (it goes with its link, below).
- **More than one member** (bank or manual, 0.6-1c): `confirm` must be the account's name (trimmed, any case), else `400 invalid` "Typ de naam van de rekening om te bevestigen." and nothing changes. The other members get a `deleted` notice that outlives the account (see `GET /api/alerts`).

Audit-logged (`account_deleted`, `account=<id>`).

### `POST /api/accounts/{id}/leave` (0.6-1c)
The viewer leaves an account (manager or not). Answers `200 {"handedOverTo": null}`, or, when the viewer was the manager, `200 {"handedOverTo": {"userId": 2, "name": "Partner"}}`. In one transaction:
- the viewer's `account_access` row and the viewer's own source of this account go (with the viewer's notices about it, their join offers for it, their recurring items on it, their transfer overrides on its transactions and their contribution senders on it; every contribution share of the account is reset to equal); the viewer's connection stays and keeps its other accounts. The other members' `member` notices about the viewer joining go too.
- **Hand-over**: when the viewer was the manager, the role passes to the longest-standing remaining member (`joined_at` ascending, then user id), who also gets permission `edit`.
- **Primary promotion** (shared with `DELETE /api/connections/{id}` and `DELETE /api/users/{id}`): when the account has sources left but no primary any more, the oldest fallback becomes primary: the fallback whose owner joined the account first, then the lowest connection id (sources have no timestamp of their own). The account's pending rows then belong to the new primary (only the source of a pending row replaces it).
- Notices: every remaining member gets `left`; the new manager also gets `manager`.

The last member cannot leave: `400 invalid` "Je bent het laatste lid. Verwijder de rekening of haal je koppeling weg." No access: `404`. Audit-logged (`account_left`, `account=<id>`, plus ` manager=<userId>` on a hand-over).

### Invitations (0.8-0b)
An account is **shared** when its manager declared it so or when it has more than one member (`kind`, one derived value). The manager declares a one-member account shared and invites other users of this Saldo instance; whoever accepts is a member at once.

**The flag.** `PATCH /api/accounts/{id}` with `{"shared": true | false}` (alone or with the other fields), answered with the account (`kind` follows). Only the manager: a member with `edit` gets `403` "Alleen de beheerder kan dit wijzigen.", a read-only member `403` "Je mag deze rekening alleen bekijken.", a hidden account `404`. Switching off is refused while the account has more than one member (`400 invalid` "Een rekening met meer leden blijft gedeeld.") or an open invitation (`400 invalid` "Trek eerst de uitnodiging in."); when the last other member leaves, the flag stays `1` until the manager switches it off. A value that is no boolean is `400` "De gegevens kloppen niet.". Switching the flag reclassifies the account's history in the Persoonlijk/Gedeeld sums and reports (as every membership change does).

**`GET /api/accounts/{id}/invitable`**: the account's manager only. Every other user of the instance by name, whatever the account's state:
```json
{"users": [{"id": 3, "name": "Derde", "initial": "D", "state": "free", "invitationId": null},
           {"id": 2, "name": "Partner", "initial": "P", "state": "invited", "invitationId": 7}]}
```
Ordered by name; display names and initials only (never an e-mail address or an account). `state`: `member` (already holds the account), `invited` (an open invitation, `invitationId` set, else `null`) or `free`. A hidden account `404`, a member who does not manage it `403` "Alleen de beheerder kan dit wijzigen.".

**`POST /api/accounts/{id}/invitations`**: body `{"userId": 2}`; the manager of a shared account only. Answers `201 {"id": 7, "userId": 2, "name": "Partner", "createdAt": "2026-11-18T20:00:00+01:00"}` (the same shape as an item of `invitations`). Checked in this order: a missing or non-positive `userId` `400` "Kies iemand om uit te nodigen." (before the access check, so a hidden account answers it too: the same for every account id, it leaks nothing); a hidden account `404`; a member who is not the manager `403` (the same for any user id, so nobody can probe for users); an account that is not shared `400 invalid` "Zet de rekening eerst op gedeeld."; the manager themselves `400` "Je kunt jezelf niet uitnodigen."; an unknown user `404` "Niet gevonden."; a member `400` "Partner is al lid."; an open invitation of that user `409 conflict` "Partner is al uitgenodigd." (it stands). The invitee gets nothing by e-mail in 0.8: they see an alert.

**The invitee's view.** Before accepting an invitee learns the account's name and the inviter's display name, nothing else: no IBAN, balance, rows or members, and every account route answers `404` for them. They see the `invite` alert of `GET /api/alerts` (below). An invitation is open for 30 days (`InvitationTTL`): an older one is ignored on read and as good as deleted.

**`POST /api/invitations/{id}/accept`**: the invitee only. In one database transaction the viewer becomes a member with permission `edit` (the default of a joining co-holder) and `joined_at` now, without a source (the account stays fed by the manager's link; a bank link of the invitee's own for the same IBAN adds a fallback source later, see "Join"), the invitation is used up, every contribution share of the account is reset to equal, the shared flag is set (it stays when the other members leave; the same for a join offer), the other members get a `member` notice and the manager a `rules` notice when the account goes from one to two people and the manager has user rules (see `GET /api/alerts`). There is no approval step. Answers `200` with the account as the new member sees it (one item of `GET /api/accounts`, **not** wrapped in `{"account": …}` like the answer of a join offer). An invitation that is not the viewer's, unknown, used or expired: `404` "Uitnodiging niet gevonden." (nothing changes). Audit event `account_joined`.

**`DELETE /api/invitations/{id}`**: the invitee declines or the account's manager revokes; `204`; nobody gets a notice. Anyone else (a member, a stranger), an unknown or an expired invitation: `404` "Uitnodiging niet gevonden.".

**Not editable.** Once an invited person has joined, the shared state is fixed: the switch is refused (more than one member) and the acceptance cannot be undone. The manager can still change the member's permission (`PATCH /api/accounts/{id}/members/{userId}`), hand the account over by leaving, or delete it for everyone, and the member can leave. A deleted user's or account's invitations go with them.

### Contributions (0.6-5)
The members of a shared account each pay into it from their own accounts. Each member declares, from their own side, which **sender** (IBAN) pays their contribution. The figure per member and month is the sum of the shared account's **own** booked incoming rows from that member's senders: no rule is created and nothing depends on categories, rules or transfer flags, and another member's personal accounts are never used. A claim is stored in `contribution_senders` (migration 0014: `account_id`, `user_id`, normalised `iban`, one member per sender and account). Nobody ever sees another member's sender IBAN, masked or not: only a count.

**`GET /api/accounts/{id}/contributions[?month=YYYY-MM]`**: any member, read-only included. `month` defaults to the current month in Brussels; anything but `YYYY-MM` is `400 invalid` "Kies een maand als JJJJ-MM.". A hidden or unknown account `404`.
```json
{"month": "2026-11", "need": 87200,
 "members": [{"userId": 1, "name": "Bert", "me": true, "share": 50, "senders": 1, "received": 45000, "confirmed": true, "required": 43600, "covered": true},
             {"userId": 2, "name": "Partner", "me": false, "share": 50, "senders": 0, "received": 0, "confirmed": false, "required": 43600, "covered": false}],
 "mySenders": [{"id": 3, "iban": "BE68 •••• •••• 4821"}]}
```
`members` in member order (oldest first), `[]` for an account that is not shared (one member and no flag), which answers `200` with `"need": null` and `"mySenders": []` too. `share` is the agreed percentage or `null` (equal). `need`, `required` and `covered` (0.8-4) are the forecast's: for a month inside the forecast of a shared current account (the running month up to the running month + 24, the 25 months of `GET /api/planning?horizon=24`) `need` is what the account needs that month in cents, rounded **up to whole euros**, and each member's `required` is their part of the unrounded need in whole euros, rounded up: ⌈need × share / 100⌉, or ⌈need / members⌉ while no share is stored (equal), so the parts never add up to less than the need; `covered` is `received >= required`. Outside that range, for an account without a balance snapshot and for an account that is not a current account all three are `null`. They do not depend on the viewer (a member with Lezen sees the same figures). `senders` is the member's number of claimed senders. `received` (cents) is `SUM(amount)` of the shared account's rows with `status = 'booked'`, `amount > 0`, `booking_date` in the month, whose `counterparty_iban` equals one of that member's claimed senders: identical for every viewer. `confirmed` is `received > 0`: something was received this month, not "paid their part" (that is `covered`, when the month has a `required`). `mySenders` are the viewer's own claims only, IBAN masked.

**`POST /api/accounts/{id}/contribution-senders`**: claim a sender. The server takes the IBAN from something the viewer holds, never from the body. Body exactly one of:
- `{"fromAccountId": 1}`: an account the viewer holds, with an IBAN, that is not this account;
- `{"transactionId": 314}`: an incoming row (`amount > 0`) of this shared account whose sender IBAN is no account in Saldo (anyone's): for a paying account that is not in Saldo.

Answers `201 {"id": 3, "iban": "BE68 •••• •••• 4821"}`. Checked in this order: hidden account `404`; read-only member `403` "Je mag deze rekening alleen bekijken."; a personal account `400 invalid` "Een persoonlijke rekening heeft geen bijdragen."; neither or both fields `400` "Kies je eigen rekening of een ontvangen betaling."; every unusable proof (an account the viewer does not hold or that does not exist, one without IBAN, the shared account itself; a row that does not exist, of another account, outgoing, without sender IBAN, or whose sender is an account in Saldo) `400 invalid` with the one message "Dit is geen afzender die je zelf kunt kiezen. Kies je eigen rekening.", so the answer never tells whether another user holds an IBAN; a sender already claimed on this account `409 conflict` "Deze afzender is al ingesteld als bijdrage van Partner." (or "... als jouw bijdrage." for the viewer's own).

**`DELETE /api/accounts/{id}/contribution-senders/{senderId}`**: `204`. The claimant (with edit permission) or the manager. Hidden account, unknown sender or a sender of another account `404` "Afzender niet gevonden."; read-only member `403` "Je mag deze rekening alleen bekijken."; another member's sender, by a member who is not the manager, `403` "Alleen de beheerder kan dit wijzigen.".

**`PUT /api/accounts/{id}/contribution-shares`**: the manager only (their own row included). Body `{"shares": {"1": 50, "2": 30, "c7": 20}}` naming every member (user id as a string) and every contributor without Saldo (`"c<id>"`, see below) exactly once with an integer 0..100 summing to exactly 100, or `{"shares": null}` (back to equal: every share `NULL`). Answers `200` with the contributions of the current month, with the new `required` parts. Hidden account `404`; a member `403` "Alleen de beheerder kan dit wijzigen."; a personal account `400` "Een persoonlijke rekening heeft geen bijdragen."; a missing, unknown or repeated member or contributor (or no `shares`) `400` "Geef elk lid precies één aandeel."; a value that is no integer 0..100 `400` "Elk aandeel is een geheel getal van 0 tot 100."; another sum `400` "De aandelen moeten samen 100 % zijn.". The shares set each member's required part of the forecast's need (0.8-4).

**Membership changes reset them.** When a member leaves or is removed (leave, delete user), their claims on that account are deleted and every share of the account is set back to `NULL` (equal); when a member joins, every share is reset too (shares stop adding up when the members change). Deleting the account or the user cascades their claims. A remaining member's claims stay; an account that is not shared (one member and no flag) has no contributions and no `contribution` labels.

**Contributors without Saldo (0.8.1-7).** A contributor pays into a shared account without using Saldo: a **name**, an **IBAN** and a **share**, stored on the account in `contributors` (migration 0020: `account_id`, `name` 1 to 60 characters, the normalised `iban` used only to recognise the payment, `share`, `created_by`, `link_user`). One IBAN is one contributor or one member's sender per account. Contributors count like members: `received` is the sum of the account's booked incoming rows from their IBAN in the month (the same SQL as a member's sender), they get `required` and `covered` (⌈need × share / 100⌉, or ⌈need / n⌉ with n = members + contributors while no share is stored), and such a row is labelled "Bijdrage van Mama". The IBAN is never shown in full after it is stored; the masked form is for display only, never to be sent back.

`GET /api/accounts/{id}/contributions` also answers these two fields, **both left out when empty** (read an absent field as empty; a 0.8.0 answer is unchanged):
```json
{"contributors": [{"id": 7, "name": "Mama", "share": null, "iban": "BE68 •••• •••• 7034", "linkUserId": 2,
                   "received": 30000, "confirmed": true, "required": 29100, "covered": true}],
 "linkOffers": [{"contributorId": 7, "name": "Mama", "iban": "BE68 •••• •••• 7034"}]}
```
- `contributors` come after the members. `iban` (masked by `MaskIBAN`, `BE68 •••• •••• 1234`) is present only for the member who added the contributor and for the manager, who may correct it; every other member gets name, share, `received` and `required`. `linkUserId` (a pending link offer, below) is present only for the manager. `share`, `received`, `confirmed`, `required` and `covered` read as a member's (`required` and `covered` are `null` outside the forecast).
- `linkOffers` holds the manager's offers to link a contributor to **the viewer**, nobody else's, so only the offered member sees one; the masked IBAN is there so they can recognise their own account.

Every write below answers the current month's contributions as the viewer sees them (the shape above, the same masking), so no write shows more than the read.

**`POST /api/accounts/{id}/contributors`**: a member with `edit` adds a contributor; `201` with the contributions. Body `{"name": "Mama", "iban": "BE68 5390 0754 7034"}`, or `{"name": "Mama", "transactionId": 314}`: an incoming row (`amount > 0`) of this account, whose sender IBAN the **server** takes from the row (the transactions API never returns a counterparty IBAN and the web does not ask for it then). Never both. There is **no `share`** in the body: it, like any unknown field, is `400 invalid` "De gegevens kloppen niet."; shares are set only with `PUT .../contribution-shares`, and adding a contributor sets every share of the account back to equal. Checked in this order: hidden account `404`; read-only member `403` "Je mag deze rekening alleen bekijken."; a personal account `400 invalid` "Een persoonlijke rekening heeft geen bijdragen."; a missing or empty name, or one over 60 characters, `400` "Geef een naam van 1 tot 60 tekens."; neither an IBAN nor a row, or both, `400` "Geef een IBAN of een ontvangen betaling."; a typed IBAN with a bad checksum `400` "Dit lijkt geen geldig IBAN. Kijk het na."; a row that is no incoming row of this account, or has no sender IBAN, `400` "Dit is geen afzender die je zelf kunt kiezen. Kies je eigen rekening." (the generic refusal of `contribution-senders`); an IBAN already used on this account, by a member's sender or another contributor, `409 conflict` "Deze IBAN kan je hier niet gebruiken." (one text whoever holds it, so it names nobody). An IBAN of an account in Saldo is **accepted** and matched only against this account's own rows: nothing outside the account is looked up, so no answer tells whether an IBAN is in Saldo.

**`PATCH /api/accounts/{id}/contributors/{contributorId}`**: any member with `edit`; body any of `name` and, to change the IBAN, `iban` or `transactionId` (as above); only what changes is sent, `{}` changes nothing and answers `200`. `200` with the contributions; the shares stay. A new IBAN clears a pending link offer (the offered member saw the old one). Errors as for `POST`. On the four routes that take a contributor id (this one, `DELETE`, `link` and `link-answer`) every `404`, a hidden account and a non-numeric id included, reads "Bijdrager niet gevonden." (not the account message of `POST`); so does an unknown contributor or one of another account.

**`DELETE /api/accounts/{id}/contributors/{contributorId}`**: the same permission; **`200`** with the contributions (not `204`); every share of the account is set back to equal. `404` "Bijdrager niet gevonden.".

**`PUT /api/accounts/{id}/contributors/{contributorId}/link`**: the manager only; body `{"userId": 2}` offers to link the contributor to that member, `{"userId": null}` takes the offer back; `200` with the contributions. A `userId` that is no member of the account who may edit (zero, negative, unknown, a user outside the account or a read-only member alike) is `400 invalid` "Kies een lid van deze rekening.", so nobody can probe for users; a member who is not the manager `403` "Alleen de beheerder kan dit wijzigen.". The offer appears in the offered member's `linkOffers` and in the manager's `linkUserId`.

**`POST /api/accounts/{id}/contributors/{contributorId}/link-answer`**: the offered member only; body `{"yes": true}` or `{"yes": false}` (a missing `yes` is `400` "De gegevens kloppen niet."); needs `edit`. `yes`: in one database transaction the contributor's IBAN becomes the member's own `contribution_senders` row, the contributor is deleted and every share is reset to equal; audit event `contributor_linked` (`account`, `contributor` and `user` ids, never the IBAN). `no` clears the offer and nothing else moves. `200` with the contributions (after a yes, `mySenders` holds the masked IBAN). A contributor that is not offered to the viewer (offered to someone else, not offered at all, or unknown) is `404` "Bijdrager niet gevonden.": one answer, so nobody learns of other members' offers. So a member's sender is never set without that member's own yes.

**A member's own account wins.** `POST .../contribution-senders` with a `fromAccountId` whose IBAN a contributor of this account holds replaces the contributor: it is deleted in the same transaction, the shares go back to equal, and the audit event `contributor_replaced` carries ids only. A `transactionId` proof never replaces one: `409 conflict` "Deze IBAN kan je hier niet gebruiken.". So nobody can block a member's own sender by registering it as someone else.

**Elsewhere.** `PATCH /api/accounts/{id}` with `shared: false` is `400 invalid` "Verwijder eerst de bijdragers." while the account has contributors (after the open-invitation check). `GET /api/transactions` rows from a contributor's IBAN carry `"contribution": {"name": "Mama", "me": false, "contributorId": 7}` (the label "Bijdrage van Mama"; no IBAN). `GET /api/planning` `contribution.members` lists the contributors after the members as `{"contributorId": 7, "name": "Mama", "me": false, "share": 33, "required": 29100}` with no `userId` (a member has `userId` and no `contributorId`). Contributors' IBANs also count as senders for the recurring-item detection, so their transfers are suggested as kind `contribution`. Contributors belong to the account: they stay when a member leaves or the manager hands over, deleting the account deletes them, and deleting a user sets `created_by` to NULL.

**Known limits.** A link can only be offered to a member who may edit (the answer needs `edit`; a read-only member is refused like a non-member). The `409` for an IBAN that is already a member's sender or a contributor confirms that fact to an editor; the text names nobody. Prefilling a contributor from an incoming row shows the creator that sender's masked IBAN. A contributor's payment from another IBAN is not `received`. A categorisation rule built from such a row shows its masked IBAN to the account's members (0.4 rules, unchanged). Contributors get no notifications.

### `GET /api/transactions`
Query: `account` (id, optional), `scope` (`alles` | `persoonlijk` | `gedeeld`, optional, default `alles`), `q` (search in counterparty, communication and amount), `uncategorised=1`, `category` (0.7-2, below), `from` and `to` (booking dates `YYYY-MM-DD`, both inclusive, each optional), `before` (opaque cursor from `next`), `limit` (default 50, max 200).

**`category`** lists the rows behind one expense row of `GET /api/reports/months`, so Overzicht can open what it counts. The value is a **top category** id (its subcategories roll up into it; a subcategory id lists the rows booked on that subcategory alone, see the detail values below), `none` (the report's "Niet gecategoriseerd" expense row), `toShared` or `toOwn` (the two transfer rows). It uses the report's rule and selection (`ledger/reports.go`, one source), with `from` and `to` as the month: only **booked** rows of the viewer's **current** accounts (the account if `account` is given, and then `scope` does not filter, as in the report; else the accounts of the `scope`), so pending rows and rows of savings and investment accounts never match; a transfer never matches a category (it matches `toShared` / `toOwn`, or nothing when it is inside the selection); a split row matches under each category one of its parts has (listed once, with its full amount), and under `toShared` / `toOwn` when it is such a transfer. **Saving categories (0.8-0a):** the id of a top category that counts as saved lists the rows and split parts saved in it (it has no expense row; a transfer inside the selection stays out). **`saved`** lists every row behind the report's `saved` (Gespaard): detected transfers to savings and investment accounts, rows and split parts in a saving category, and the rows that subtract (a withdrawal or interest in a saving category); each row keeps its own signed amount, the sum of the listed rows' saved parts is the report's `saved` with the sign flipped (web: `/transacties?categorie=gespaard`). `Total` and the cursor count the filtered rows. `uncategorised=1` is a different filter and unchanged. **Detail values (0.8.1-1)**, one for every number of `GET /api/reports/months?detail=1`, same rule and selection: `<id>` (a top category id rolls up, as above; the id of a subcategory is that subcategory alone, in the expense or the saved bucket), `<id>-zelf` (the **own part** of that category: what is booked on it itself, not on its subcategories), `income-<id>` (income rolled up for a top category, own rows for a subcategory), `income-<id>-zelf`, `income-transfer` (income from an own or shared account outside the selection), `income-none` (uncategorised income) and `saved-account-<id>` (saved by a transfer to that savings or investment account). The id is a plain decimal. A value that is none of these, `saved`, `none`, `toShared` or `toOwn` answers `400` "Kies een categorie." (an unknown id is an empty list); with `category`, an `account` that is a savings or investment account answers `200` with an empty list (`items` `[]`, `total` 0: no report row sits behind such an account; `GET /api/reports/months` keeps its `400` "Kies een betaalrekening." there), and a hidden or unknown account stays `404`.
```json
{
  "items": [
    {
      "id": 101,
      "accountId": 1,
      "bookingDate": "2026-11-18",
      "amount": -2499,
      "counterparty": "Bol.com",
      "communication": "Bestelling 4471-2210",
      "status": "pending",
      "category": null,
      "categoryOrigin": null,
      "ruleId": null,
      "note": null,
      "splits": null,
      "transfer": false,
      "transferKind": null,
      "transferOverride": null,
      "contribution": null
    }
  ],
  "next": null,
  "total": 1
}
```
Newest first (booking date, then id). `status`: `pending` | `booked`. `category`: `{"id": 3, "name": "Boodschappen", "colour": "c2"}` or `null` (`colour` is the effective category colour: a pastel token `c1` … `c16`, `soft`, or a custom `#rrggbb`, see "Categories"). `categoryOrigin` (0.4-3): `manual` | `rule` | `suggestion` | `import`, `null` without a category. `ruleId`: the rule that set the category, only when the viewer can see that rule (the viewer's own user rule, or a rule of an account the viewer holds); otherwise `null`, also when the origin is `rule` (a user rule of another member, or a deleted rule): another user's rule id is never shown. `note`: text or `null`, seen by every member of the account (read-only ones too). `splits`: `null`, or the parts of a split transaction in stored order, `[{"category": {"id": 3, "name": "Vrije tijd", "colour": "c3"}, "amount": -6492}]`, signed cents like `amount`; a split row shows `category`, `categoryOrigin` and `ruleId` as `null` (see "Categorise a transaction"). `transfer`: true for a transfer between the viewer's own accounts (shown in text colour, not as an expense); see "Transfers" for the rules. `transferKind` (0.6-3): `saved` | `shared` | `internal`, `null` when `transfer` is false. `transferOverride` (0.6-3): the viewer's own "Is een overschrijving" (`true`) / "Is geen overschrijving" (`false`), `null` without one. `contribution` (0.6-5): `{"name": "Partner", "me": false}` on an incoming (`amount > 0`) booked row of a shared account whose sender IBAN is a member's claimed contribution sender of that account ("Bijdrage van Partner"; `me`: the viewer's own claim), else `null` (personal accounts, pending and outgoing rows, unclaimed senders); computed from that account's `contribution_senders` only, see "Contributions". `next` is a cursor string or `null`. `total` is the number of rows that match the filters (all pages; the cursor and `limit` do not change it), so `uncategorised=1&limit=1` gives the count for the badge. The amount search reads `12,50`, `12.50`, `€ 12,50` and `-12,5` as € 12,50 (the sign is ignored), whole euros as every amount of that euro (`12` is € 12,00 to € 12,99, never € 120). A search that does not parse as one clear amount (for example `1.50.0`) adds no amount match; the text still searches counterparty and communication. `uncategorised=1` lists the rows without a category and without split parts that are not a transfer for the viewer (the count of the categorise alert). The search does not look in notes. Invalid parameters answer `400`; a `limit` above 200 is capped at 200.

### `GET /api/alerts`
The alerts for Start, already scoped to the viewer.

Query: `scope` (`alles` | `persoonlijk` | `gedeeld`, optional, default `alles`, also when missing or empty; anything else answers `400 invalid`). It narrows the planning alerts (0.8-4: only the current accounts of the scope) and the "te categoriseren" alert (0.6-4): the latter counts the uncategorised transactions of the accounts in the scope, the same rows as `GET /api/transactions?scope=...&uncategorised=1`, and is left out when that is 0. The other alerts do not change; the ones about one account carry its `accountId`, so the client hides them when that account is outside the scope.
```json
[
  { "kind": "warn", "type": "sync", "title": "Gedeelde rekening niet bijgewerkt sinds zondag 04:02", "note": "Argenta stuurde geen nieuwe gegevens · bekijk de koppeling", "href": "/bankkoppelingen", "accountId": 4 },
  { "kind": "warn", "type": "consent", "title": "Toestemming verloopt over 12 dagen", "note": "Argenta · opnieuw autoriseren", "href": "/bankkoppelingen" },
  { "kind": "ok", "type": "categorise", "title": "4 transacties te categoriseren", "note": "", "href": "/transacties?filter=niet-gecategoriseerd" }
]
```
`kind`: `neg` | `warn` | `ok`; `type`: `consent` | `sync` | `categorise` | `member` | `rules` | `left` | `manager` | `deleted` | `invite` | `planning`.

`accountId` (optional) is on the alerts about one account (`sync`: an account that is no longer synced, or not updated for 36 hours; `member`, `rules`, `left`, `manager`; `planning`) and left out of the others (also of `deleted`: the account is gone), so a client can hide an alert about an account outside the scope. `noticeId` (optional, 0.6-1a) is on the alerts that come from a stored notice (`member`, `rules`, `left`, `manager`, `deleted`); `POST /api/notices/{id}/read` dismisses them. Order: red (`neg`) first, then the stale-account warnings, then the `planning` alerts (the red ones, then the buffer ones, each in account order), then the consent-expiring warnings, then the `rules` notices, then the `invite` alerts, then the `member` notices, then "te categoriseren".

Planning alerts (0.8-4), from the account-level forecast (see "Forecast"): per current account of the viewer's scope (`scope`, default `alles`), looking from the running month to the running month plus the viewer's look-ahead (`users.lookahead_months`: 1, 3 or 6, default 3; no screen sets it before 0.9-4), at most one of each kind per account, month **ends** only. `neg`: the first of those months that ends below 0, "Zichtrekening staat rood in februari" / "Verwacht eindsaldo −€ 1.134 · bekijk de planning"; `warn`: the first month before that one (or in the window when there is no red month) that ends at 0 or more and below the buffer, "Zichtrekening zakt in de buffer in januari" / "Verwacht € 635, € 265 onder de buffer van € 900". Month names are Dutch lower case, with the year when the month is more than 11 months ahead ("in januari 2028"); amounts are whole euros, rounded half up. `accountId` is the account's, `href` is `/planning?maand=<YYYY-MM>#maanden` (that month). An account without a balance has none; another user's accounts never give one:
```json
{ "kind": "neg", "type": "planning", "title": "Zichtrekening staat rood in februari", "note": "Verwacht eindsaldo −€ 1.134 · bekijk de planning", "href": "/planning?maand=2027-02#maanden", "accountId": 1 }
```

Invitations (0.8-0b), built from the viewer's open invitations, not stored notices (see "Invitations"): `invite`, `ok`, for the invitee only, until they accept or decline or it is 30 days old. It names the account and the inviter and nothing else (no `accountId`: the account is not the invitee's yet); `invitationId` is the id for `POST /api/invitations/{id}/accept` and `DELETE /api/invitations/{id}`. The `href` opens the invitation on Rekeningen:
```json
{ "kind": "ok", "type": "invite", "title": "Bert nodigt je uit voor Vakantiepot", "note": "Voeg de rekening toe om ze samen te volgen", "href": "/rekeningen?uitnodiging=7", "invitationId": 7 }
```

Notices (0.6-1a), stored when someone joins an account (see "Join"), one per addressee, shown until that addressee reads it and only while the addressee still holds the account; no e-mail or push (0.9):
- `member`, `ok`, for every other member: `{"kind": "ok", "type": "member", "title": "Partner sluit aan bij Gezinsrekening", "note": "Partner mag bewerken · ziet de geschiedenis van deze rekening, nooit je persoonlijke rekeningen", "href": "/rekeningen/2", "accountId": 2, "noticeId": 1}`. The note follows the member's permission when the alerts are read (0.6-1b): "Partner mag alleen lezen · …" once the manager made Partner read-only. Dropped when Partner leaves the account.
- `rules`, `warn`, for the manager only, when the account went from one to two members and the manager has user rules: `{"kind": "warn", "type": "rules", "title": "Je regels voor Gezinsrekening gelden niet meer", "note": "Een regel van jezelf geldt alleen op een rekening met één lid · zet ze om naar regels van de rekening", "href": "/rekeningen/2", "accountId": 2, "noticeId": 2}`.

Lifecycle notices (0.6-1c), in the same lists as the `member` notices (information) and the `rules` notices (warnings). The actor's name is stored with the notice and shown as it was at the event (a later rename never shows: the actor may share no account with the reader any more), so it also reads right after the actor's user is deleted.
- `left`, `ok`, for every remaining member when someone leaves (also through a deleted user): `{"kind": "ok", "type": "left", "title": "Partner heeft Gezinsrekening verlaten", "note": "Partner ziet deze rekening niet meer", "href": "/rekeningen/2", "accountId": 2, "noticeId": 3}`.
- `manager`, `ok`, for the new manager after a hand-over (the actor is the new manager): `{"kind": "ok", "type": "manager", "title": "Je bent nu beheerder van Gezinsrekening", "note": "De beheerder beslist wie de rekening mag bewerken", "href": "/rekeningen/2", "accountId": 2, "noticeId": 4}`.
- `deleted`, `warn`, for every other member when the manager deletes a shared account; it outlives the account (the account name is stored on it) and has no `accountId`: `{"kind": "warn", "type": "deleted", "title": "Bert heeft Gezinsrekening verwijderd", "note": "De rekening en haar geschiedenis zijn voor alle leden weg · je koppeling en je andere rekeningen blijven", "href": "/rekeningen", "noticeId": 5}`.

- `category` (0.9.2-9), for every user but the actor when someone merges or deletes a category (the tree is shared); `warn` for a delete, `ok` for a merge; names only, never a count; `href` `/categorieen`; `noticeId` is a **category notice** id, dismissed with `POST /api/category-notices/{id}/read` (not `/api/notices`). The actor's name (stored at the event) shows only to a viewer who shares an account with the actor when the alerts are read, else "Iemand" (also once the actor is deleted). Kept 60 days. They sit with the account notices: a delete after the `rules` warnings, a merge after the `member` notices.
  - merge: `{"kind": "ok", "type": "category", "title": "Bert heeft Poes samengevoegd met Huisdieren", "note": "Wat bij Poes stond, staat nu bij Huisdieren", "href": "/categorieen", "noticeId": 1}`;
  - delete with a target: title "Bert heeft Poes verwijderd", note "Transacties staan nu bij Huisdieren · regels en budget van Poes zijn weg"; to `none`: note "Transacties staan bij Te categoriseren · regels en budget van Poes zijn weg". A deleted branch names its top only.

### `POST /api/notices/{id}/read` (0.6-1a)
Marks the notice read for the viewer only and answers `204` (again `204` when it was read). A notice addressed to someone else, or unknown: `404`.

### `POST /api/category-notices/{id}/read` (0.9.2-9)
The same for a category notice (`type: "category"`): `204`, again `204`; another user's or an unknown id `404` "Melding niet gevonden.".

Bank alerts (0.3-2), per connection of the viewer; a pending connection never raises one:
- `consent`, `warn`: the consent ends within 14 days ("Toestemming verloopt over N dagen"). `consent`, `neg`: the consent has lapsed ("Toestemming voor <bank> is verlopen", note "Synchronisatie gestopt · opnieuw autoriseren").
- `sync`, `neg`: **"Synchronisatie gestopt · <bank>"**, when a connection that is not expired has had no successful sync for more than 72 hours (note "Niet bijgewerkt sinds <when>", or "Nog nooit gesynchroniseerd"). "Last good" is `last_sync_at`, or, for a connection that never synced, the later of the consent start and its creation. It replaces "Synchronisatie mislukt" for that connection.
- `sync`, `warn`: an account that was not updated for 36 hours ("niet bijgewerkt sinds ..."); left out when its connection already raises one of the red alerts above.

The same moments send e-mails (`notification_log` keeps them from repeating): "Koppeling verloopt" at 14 and at 3 days (only the 3-day one when first seen at 3 days or less), "Synchronisatie gestopt" once per lapse and once per failing episode. Only the connection owner gets them; `notification_prefs` with `email = 0` for type `consent` or `stop` turns them off.

### `GET /api/connections`
The viewer's own bank connections.
```json
[
  { "id": 1, "bank": "Argenta", "since": "2026-06-03", "validUntil": "2026-11-30", "daysLeft": 12, "lastSync": "2026-11-18T04:02:00+01:00", "status": "ok", "accounts": [1, 4] }
]
```
`status`: `ok` | `stale` (no successful sync for 36 hours) | `failed` (the last sync failed) | `expired` (the consent lapsed) | `pending` (linking not finished).

### `DELETE /api/connections/{id}?history=keep|delete` (0.3-4)
Removes the viewer's own bank link (analysis 4.8); `history` is required (`400` without it), another user's connection answers `404` at once, exactly as one that does not exist (0.6-2: it is checked before waiting for a sync, so the wait never tells that someone else's link exists). It waits for a sync of the viewer's link that is running; when that sync is still running after 30 seconds it answers `503 unavailable` ("Er loopt nog een synchronisatie. Probeer het over een minuut opnieuw.") and nothing is removed: the link can be removed again afterwards. When it goes ahead, always: the connection becomes `revoked` (it leaves `GET /api/connections`, is never synced and sends no reminders), its sealed session and the sealed Enable Banking key and application id on it are wiped (link again: store the key in Instellingen and link; the IBAN match re-attaches the kept accounts, without duplicates), and the accounts it fed lose it as a source.
- `keep`: every account and all its transactions and balances stay; the accounts show `syncStatus: unlinked`.
- `delete`: additionally deletes, in one database transaction, the accounts that only this link feeds **and** of which the viewer is the only member, with their transactions, splits, balances and everything else of theirs. An account another member still sees is kept (as with `keep`), never deleted by one member's link removal.

In both cases (0.6-1c), when this link was the primary source of a kept account that has a fallback, the oldest fallback becomes primary (see "Primary promotion" under `POST /api/accounts/{id}/leave`). The manager linking again afterwards is attached to such an account as a fallback instead of being skipped.

Answers `200 {"deleted": [1], "kept": [4]}` (account ids). Audit-logged (`bank_link_removed`, with the choice and the counts).

### `POST /api/sync`
Starts a sync of the viewer's connections in the background (in demo mode: only records a sync, at once) and answers `202 {"started": true}` immediately; poll `GET /api/sync` for the outcome. The 15-minute cooldown starts when a sync starts: another call within 15 minutes answers `429` with a Dutch message and a `Retry-After` header (seconds). While a sync of the viewer is still running (also the first sync of a link), a call answers `202 {"started": false, "running": true}` and does not use the cooldown.

### `GET /api/sync`
The viewer's sync state, to poll (the web app polls every 2 seconds) after `POST /api/sync` or the link callback:
```json
{ "running": false, "startedAt": "2026-11-18T20:00:00+01:00", "finishedAt": "2026-11-18T20:00:12+01:00",
  "connections": [{ "id": 1, "status": "ok", "lastSync": "2026-11-18T20:00:12+01:00", "error": null }] }
```
`running` covers the syncs the viewer started ("Sync now", a link callback), not the nightly job; `startedAt`/`finishedAt` are of the viewer's latest run since the server started (`null` before the first one; `finishedAt` is `null` while running). `connections` are the viewer's own, as in `GET /api/connections`: `status` `ok` | `stale` | `failed` | `expired` | `pending`, and `error` the last sync's error code (`null` after a good sync), never more.

## Sign-in (phase 0.2-4)

The viewer is resolved from the **device cookie** `saldo_device`: a random 32-byte token (base64url), stored only as a SHA-256 hash in `devices.token_hash`; `HttpOnly`, `SameSite=Strict`, `Secure` when the public URL is https or the request was https at the edge (`X-Forwarded-Proto` or `CF-Visitor`, believed only from a loopback peer or one on the Supervisor's add-on network `172.30.32.0/23`, such as the Cloudflared add-on), `Path=/`, 90 days, renewed while used. With an https public URL every answer carries `Strict-Transport-Security: max-age=31536000`. One-time tokens in paths are left out of the log. A device unused for 90 days or revoked answers `401`. Demo mode (`SALDO_DEMO=1`) keeps acting as Bert without a cookie. Every unsafe request (anything but `GET`/`HEAD`) must come from the same origin (`http.CrossOriginProtection`, with the public URL as trusted origin); otherwise `403 forbidden`.

Extra error code: `invalid_code` (401). Rate-limited answers are `429` with `Retry-After`. The sign-in endpoints never reveal whether an e-mail address has an account. Limits per 10 minutes: login 20 per IP and 5 per typed address; verify 20 per IP; token and redeem together 20 per IP; 5 wrong current passwords per user.

Links in e-mails and in the add-on log use the public URL: `/setup/<token>` (first admin, 1 hour), `/uitnodiging/<token>` (invitation, 7 days), `/nieuw-wachtwoord/<token>` (reset, 1 hour). Tokens are random, stored hashed, single use.

### `POST /api/auth/login` (public)
Body `{"email": "…", "password": "…"}`. Always `200 {"challenge": "<opaque>", "email": "b•••@jouw-domein.be"}` (the typed address, masked), also for an unknown address or a wrong password; then no e-mail is sent and step 2 fails. Only when the password is right is an 8-digit code (valid 10 minutes, single use, hashed, 5 attempts) e-mailed; it replaces the user's earlier codes. Limits: per IP and per address, and at most 3 codes per user per 10 minutes: a fourth request answers `200` as above but sends no code (a `429` there would confirm the password). `400 invalid` for something that is not an e-mail address or an empty password. `503 unavailable` when no mail can be sent (SMTP not configured).

### `POST /api/auth/verify` (public)
Body `{"challenge": "…", "code": "12345678"}`. `200 {"user": {…as in /api/me…}}` and `Set-Cookie: saldo_device`. This creates a new trusted device (name from the User-Agent, for example "Safari op iPhone") and e-mails "Nieuw toestel aangemeld". Wrong, expired, used or unknown: `401 invalid_code`.

### `POST /api/auth/logout`
`204`; revokes the current device and clears the cookie.

### `GET /api/auth/token/{token}` (public)
`200 {"kind": "setup" | "invitation" | "password_reset", "email": "…" | null, "name": "…" | null}` for a live token, else `404 not_found`. Rate limited per IP.

### `POST /api/auth/redeem` (public)
Body `{"token": "…", "password": "…", "name": "…", "email": "…"}`. `setup` needs `name`, `email` and `password` and creates the first admin (only while no user exists); `invitation` needs `name` and `password` (the e-mail is the invited one); `password_reset` needs `password` and signs out every device of that user. `204`, the token is spent, and the user then signs in normally. A token that is not live answers `404 not_found`. Password: at least 12 characters, not on a short blocklist of common passwords, not the e-mail address; otherwise `400 invalid` with a Dutch message (also for a missing name, 1–40 characters).

### `GET /api/devices`
`[{"id": 3, "name": "Safari op iPhone", "createdAt": "…", "lastUsedAt": "…", "current": true}]` of the viewer's active devices.

### `DELETE /api/devices/{id}`
`204`; signs a device of the viewer out (a device of someone else answers `404`). Deleting the current device is the same as logout.

### `POST /api/devices/sign-out-others`
`204`; revokes every device of the viewer except the current one.

### `PATCH /api/me`
Body `{"name": "…"}` (1–40 characters). Answers the user.

### `PUT /api/me/password`
Body `{"current": "…", "new": "…"}`. `204`; revokes every other device. A wrong `current` answers `400 invalid` and counts against the rate limit.

### `GET /api/users` (admin)
`{"users": [{"id": 1, "name": "Bert", "email": "…", "role": "admin", "initial": "B"}], "invitations": [{"id": 2, "email": "…", "role": "user", "expiresAt": "…"}]}`. A non-admin answers `403 forbidden`.

### `POST /api/users/invitations` (admin)
Body `{"email": "…", "role": "user" | "admin"}`. `201` with the invitation; e-mails the link and replaces an earlier pending invitation for the same address. An address that already has an account, or another role, answers `400 invalid`. `503 unavailable` without mail or without `public_url` (the link needs it), or when the mail could not be sent (the invitation is then withdrawn).

### `DELETE /api/users/invitations/{id}` (admin)
`204`; the link stops working. An unknown id answers `404`.

### `POST /api/users/{id}/password-reset` (admin)
`204`; e-mails that user a reset link (1 hour, replacing an earlier unused one) and signs out none of their devices until it is used. An unknown user answers `404`; `503` as for invitations.

### `GET /api/users/{id}/removal-preview` (admin, 0.6-1c)
What `DELETE /api/users/{id}` would do, in counts only (an admin learns no names or ids of accounts they do not hold): `200 {"deletedAccounts": 2, "leftAccounts": 1, "connections": 1}`. `deletedAccounts`: the accounts where the user is the only member (personal accounts, and shared accounts the others already left), deleted with their history; `leftAccounts`: the shared accounts that stay for the other members, with the hand-over; `connections`: the user's links that are not revoked yet. It runs the delete in a transaction that is rolled back, so it equals what the delete then does. Changes nothing. Errors as for the delete.

### `DELETE /api/users/{id}` (admin, 0.6-1c)
Deletes a user; `204`. A caller who is not an admin gets `403` "Alleen een beheerder kan gebruikers beheren.", yourself `400 invalid` "Je kunt jezelf niet verwijderen.", the last admin `400 invalid` "Je kunt de laatste beheerder niet verwijderen." (over HTTP the caller is another admin, so this only guards the store), an unknown user `404` "Gebruiker niet gevonden.". In one database transaction:
- every account where the user is the only member is deleted with its history;
- every other account the user holds is left as with `POST /api/accounts/{id}/leave` (hand-over, primary promotion, `left` and `manager` notices);
- the user's connections are revoked and their sealed session, key and application id wiped; their join offers go;
- the user row goes. Devices, sign-in codes, tokens, preferences, connections (and so their remaining sources), user rules, mappings, suggestions, notification rows, transfer overrides and notices addressed to the user cascade; `audit_log.user_id`, `created_by` columns and notice actors become `NULL`.

Audit-logged (`user_deleted`, by the admin, `user=<id> deleted=<n> left=<n> connections=<n>`); that line survives the user.

Audit log (`audit_log`): code sent, sign-in ok or failed, new device, device signed out, password changed or a wrong current password, invitation sent and accepted, reset sent, setup done, rate limit hit (once per window), a bank link removed, an account deleted, an account joined (`account_joined`), an account left (`account_left`), a user deleted (`user_deleted`), a member's permission changed (`member_permission`), a CSV import done (`import_done`: account, batch and counts, never file content), an import undone (`import_undone`: batch id and counts), an export of the viewer's data (`data_exported`: `format=… parts=…`, never content), a category removed (`category_removed`: the category's id and `moveTo`, never counts), and since 0.9.2-8 a category merged (`category_merged`: `category=<id> into=<id>`), archived (`category_archived`), restored (`category_unarchived`) and moved (`category_moved`: `category=<id> parent=<id|none>`, written when a `PATCH` names `parentId`), ids only, never names or counts, the user being the actor. Rules, categories set by hand, renames, recolouring and the order of categories, notes and splits are not audit-logged. IP from `CF-Connecting-IP` only when the connection comes from a loopback address or the Supervisor's add-on network `172.30.32.0/23` (the Cloudflared add-on), else the remote address.

## Bank link (phase 0.2-6)

Real bank data comes from Enable Banking (`server/internal/bank/enablebanking`); demo mode and tests use the fake provider. Secrets (the application's private key, the bank session id) are stored sealed with `internal/secrets`, never returned by the API and never logged.

**Redirect URL.** The user comes back from the bank to the web page `<public_url>/bankkoppelingen/terug?code=…&state=…`, not to an API route: that navigation starts on the bank's site, so the `SameSite=Strict` device cookie is not sent with it. The page then calls `POST /api/bank/callback` from within the app (same site, cookie sent). The same URL is what the user registers as redirect URL in their Enable Banking application.

**One connection per bank.** A user has one Argenta connection: saving the credentials the first time creates it with status `pending` (it shows in `GET /api/connections`), and every later link of that user is a (re-)authorisation of it.

**Demo mode** runs the same code against the fake bank: the "consent page" is the redirect page itself with `code=demo`, and the callback re-matches the demo accounts by IBAN (no duplicates) and runs its first sync against the fake bank. Without `public_url`, demo mode builds the redirect URL from the request's own origin. `POST /api/sync` in demo mode still only records a sync. There is no nightly job in demo mode.

The callback runs detached from the request, so a browser or tunnel that gives up does not lose a consent the bank has already confirmed. Syncs run in the background for up to 5 minutes each, never in a request: behind Cloudflare a request over 100 seconds answers `524`.

### `GET /api/bank/enablebanking`
`{"configured": true, "applicationId": "…", "redirectUrl": "https://…/bankkoppelingen/terug"}`. `configured` is false until a key is stored; `applicationId` is then null. `redirectUrl` is null when no `public_url` is set (linking then answers `503`). Never returns the key. Demo mode: `configured: true`, `applicationId: "demo"`.

### `PUT /api/bank/enablebanking`
Body `{"applicationId": "…", "privateKey": "-----BEGIN … PEM"}`. The key must parse as an RSA PEM key, and a connection test (Enable Banking `GET /application`) must succeed; otherwise `400 invalid` (Dutch message saying what is wrong) or `503 unavailable` when the provider cannot be reached. Stores both for the viewer (sealed key) and answers like `GET`. Replacing the key keeps existing links. Demo mode: `400 invalid` "Niet beschikbaar in de demo.".

### `POST /api/bank/link`
Body `{"connectionId": 1}` (optional, the body may be left out; present = re-authorise that connection, absent = the viewer's Argenta connection). Answers `200 {"url": "https://…"}`: the bank's consent page. The server makes a random `state`, kept in memory with the viewer, the connection and an expiry of 15 minutes, single use. The consent asks for the maximum `valid_until` (180 days). Not configured: `400 invalid`; no `public_url`: `503`; a connection id that is not the viewer's: `404`; Enable Banking refuses (for example a redirect URL not registered in the app): `400 invalid`; Enable Banking unreachable: `503`. Limit: 10 per user per hour.

### `POST /api/bank/callback`
Body `{"code": "…", "state": "…"}`. The `state` must be known, unexpired, unused and bound to the signed-in viewer, else `400 invalid` with one generic Dutch message (nothing about which check failed); a state is spent by any attempt, also by someone else's. Then: create the session at the bank (a code the bank refuses: `400 invalid`; unreachable: `503`), store the sealed session id, the consent start and `valid_until`, mark the connection active, match every returned IBAN, and start the first sync in the background (also while a "Sync now" of the viewer runs; it does not use the cooldown). Answers `200 {"connection": <as in GET /api/connections>, "accounts": [<as in GET /api/accounts>], "offers": [{"id": 12, "iban": "BE68 •••• •••• 4821", "bank": "Argenta"}], "joined": [{"id": 2, "name": "Vakantiepot"}], "skipped": [{"iban": "BE68 •••• •••• 4821", "reason": "exists"}], "missing": [{"iban": "BE68 •••• •••• 4821", "name": "Zichtrekening"}]}` at once (`offers`, `joined`, `skipped` and `missing` always arrays; `joined`, 0.8-0b: the accounts the viewer joined at once through an open invitation, see "Join", each also in `accounts`); `accounts` are the accounts this consent feeds, as they are before that sync (a new account: no balance, no transactions, `syncStatus: stale`), and `connection.status` is that of before the sync too. Poll `GET /api/sync` until `running` is false for the outcome.
- Matching is by IBAN. A new IBAN creates a bank account with the viewer as manager (type `current`, the bank's product name as name, default colour, buffer 0). An IBAN the viewer already has for this connection is updated, never duplicated (re-authorisation). An IBAN that is already a bank account the viewer does not hold becomes a join **offer** (see "Join"): nothing is linked and nothing about the account is shown but its masked IBAN and the bank of the viewer's own connection. An IBAN of an account the viewer holds that this connection does not feed (and cannot take over) is skipped with reason `exists`. An account the bank returns without an IBAN is left out. An account the new consent no longer covers is kept but not fetched any more: it is marked at once as the next sync would (its source `failed` with `not_shared`, shown on the account as "Niet gedeeld bij de laatste toestemming") and listed in `missing` (masked IBAN and name; only accounts this connection fed before and the viewer holds, never anyone else's; empty on a first link). A later consent that lists it again takes the mark away with its first sync.
- The first sync does not undo the link when it fails: the connection is kept and its `status` shows `failed`.

### Join (phase 0.6-1a)
Joining is bound to a consent: the callback that listed an existing IBAN records an offer for that connection (one per connection and account; a re-link refreshes the same offer, with the new provider account id and a new 24 hours, and drops the offers the new consent no longer lists). The join call names the offer, never an account id. An offer belongs to the user whose connection it is; another user's offer answers `404`, as an unknown one does.
- `GET /api/join-offers`: `[{"id": 12, "iban": "BE68 •••• •••• 4821", "bank": "Argenta", "createdAt": "2026-11-18T20:00:00+01:00"}]`, the viewer's own offers younger than 24 hours (`createdAt` is when the consent last listed the IBAN).
- `POST /api/join-offers/{id}/accept`: `200 {"account": <as one item of GET /api/accounts>}`. In one database transaction: the viewer becomes a member with permission `edit`, the offer's connection becomes a `fallback` source of the account (fetched only while the primary is stopped, see "Primary and fallback sources"), the other members get a `member` notice (the manager also a `rules` notice, see `GET /api/alerts`) and the offer is used up; the account is then `shared` for everyone, with still exactly one manager. An offer that is not the viewer's, unknown, or already used: `404` (nothing changes). Older than 24 hours, or its connection is no longer active (expired, revoked, consent lapsed): `400 invalid` "Koppel de rekening opnieuw om aan te sluiten." (nothing changes). Audit event `account_joined`.
- `DELETE /api/join-offers/{id}`: declines ("Niet nu"), `204`; not the viewer's or unknown: `404`.
- **Invited users join at once (0.8-0b).** When the callback lists the IBAN of an account the viewer holds an open invitation for (see "Invitations"), no offer is made: in the same database transaction the viewer becomes a member with permission `edit`, this connection becomes a `fallback` source of the account, the invitation is used up and the same notices and share reset follow as for an accepted offer. The callback answers the account under `joined` (`[{"id": 2, "name": "Vakantiepot"}]`, also in `accounts`) and not under `offers`; audit event `account_joined`. Without an invitation nothing changes: the IBAN becomes an offer as above.

### Sync with a real connection
A sync of a connection (from `POST /api/sync`, the link callback or the nightly job) unseals the credentials and, per account, fetches transactions (all pages) and balances, then stores them in one database transaction: new transactions (dedupe by `ledger.Keyed`/`ledger.StoreFetch`; a pending row without booking date uses its value date), the bank balance as a `balance_snapshot` (origin `bank`; at most one per account, date and origin: a later sync of the same day updates it) and the account's `last_sync`. An account without stored transactions is fetched without a `from` date (`strategy=longest`): that is the first sync of a new link. Otherwise the sync starts 14 days before the account's newest stored transaction, also after re-authorising, which fetches what was missed while the consent had lapsed.
- **Pending follows the bank.** After a complete fetch of an account, its pending rows of that connection dated inside the fetched window that the bank no longer reports as pending are deleted (booked now: the booked row arrives in the same fetch; or gone). Booked rows are never deleted. A failed fetch changes nothing.
- **Dedupe.** Booked rows with an entry reference: IBAN + reference; other rows: a hash of date, amount, counterparty and communication, with an occurrence number for identical rows in one fetch (two coffees on one day). A reference the bank reuses for a transaction with another date or amount is stored as another transaction; a booked row whose reference changed (same content, while the old reference is no longer reported) is not stored twice.
- **Status per account.** Each account's `account_sources` row holds its status, last sync, last attempt and last error code; one failing account does not stop the others. The connection is `ok` only when every account synced, else `failed` with the first error code. A lapsed session (`bank.ErrSessionExpired`) marks the connection `expired` (it is then left alone until it is re-authorised). Only an error code is stored, logged or returned: the provider's code (`ASPSP_ERROR`), `http_<status>`, `timeout`, `canceled`, `credentials` (the key or session cannot be unsealed), `session_expired` or `provider_error`.
- **One at a time.** A connection never syncs twice at once: "Sync now" during another sync of it waits for that one; the callback waits and then syncs; the nightly job skips it until its next check.
- **Nightly.** Outside demo mode a job checks every 10 minutes and syncs, one connection after another, every active connection that had no attempt since 04:00 (Brussels) today, once it is past 04:00, so a restart or the Home Assistant backup window only delays it. A failed attempt is retried after 30 minutes, then 1 hour, with at most 3 background attempts per connection per day (kept in the database, so restarts do not reset them). "Sync now" is not capped by this and a good manual sync after 04:00 counts as the day's sync.

### Primary and fallback sources (0.6-1d)
An account's first link is its `primary` source, a joiner's link a `fallback`. Every sync (nightly, "Sync now", the link callback) fetches an account through exactly one link, its **carrier**: the primary, unless the primary is **stopped** and a fallback can take over; then the oldest such fallback (its owner joined the account first, then the lowest connection id). A fallback can take over when its connection is `active`, its consent has not lapsed and the consent lists the account. Without one the primary carries even when stopped, so an account with one link syncs exactly as before.
- **Stopped** is decided per account from what was stored before this sync, never from tonight's outcome and never from the order in which connections sync: the primary's connection is not `active` (expired), its consent lapsed, the current consent does not list the account (`not_shared`), or its row has been failing for longer than 36 hours (the threshold at which an account reads `stale`): status `failed` with a last good sync more than 36 hours ago (or none). A row failed with `not_shared` or `session_expired` does not count once the connection is active again with a consent that lists the account (a new consent). A primary that was not tried (Saldo was off) is not failing. A primary attempted earlier in the same sync counts as that sync's carrier. Before 0.6-1d a fallback was meant to take over as soon as the primary's sync failed; it now waits until it has been failing for 36 hours.
- **Coming back.** A primary stopped by failures is tried again once its last attempt is more than 36 hours old (that night the fallback does not fetch; data can then be up to two nights late); one stopped by its consent carries again after re-authorising.
- **A stopped primary that a fallback carries is not fetched**, its row is left as it is (also when its connection then fails as a whole, on a lapsed session or unreadable credentials), and its connection ends `failed` with the row's error code (`session_expired` for a lapsed consent without one), so its owner still gets the "Synchronisatie mislukt/gestopt" alert and mail. A connection whose only accounts are idle fallbacks makes no bank call and ends `ok`.
- **Takeover fills the gap.** The carrier fetches from 14 days before the account's newest stored booking (any source), with the usual dedupe; nothing new is matched. Before storing, the account's pending rows of its other sources are moved to the carrier (in the same database transaction), so the carrier's fetch replaces them as usual and their note and manual category go to the booked row; the same happens when the primary carries again.
- **Two syncs of one account at once** (a carrier change while a fetch runs) store one after the other (immediate transactions): no duplicates and no `store_failed`.
- **"Sync now"** syncs the viewer's own links only: an account another member's link carries is updated by that link's next sync.
- **Entry references** (tested with the fake bank, to verify with real data): a booking that two consents list under different references is stored once (a new reference on a stored booking with the same content whose own reference this fetch does not list counts as the same booking). Two identical bookings on one day (same amount, counterparty and communication) with references: when the stored one came through the other link and the carrier lists both under its own references, the second collapses into the first and is missing while that link carries; it arrives once the link that stored the first carries again, if it is still inside that fetch window. Without references both are kept (content key and occurrence).

**Which balance.** The snapshot is the booked balance, because pending rows stay out of the totals (4.1) and an "available" balance can include a credit line: of `ITBD` (interim booked) and `CLBD` (closing booked) the one with the newer date, `ITBD` on the same date; without a booked balance `XPCD` (expected), else the first one reported (verify in S1 which types Argenta sends).

## CSV import (phases 0.3-6 and 0.5-2)

A CSV file goes into one account the viewer may edit, or, for a file with an account column (Bilance), into several: the fallback when the bank API fails, a way to bring in older Argenta history, and the Bilance history. The server parses the file and stores its rows through the sync's own key path (`ledger.Keyed`, `ledger.InsertTransactions`); the web app only sends the file, the column mapping and the settings. Every import is a batch, one per account the rows go to.

**Upload.** The two `POST` routes take `multipart/form-data`, not JSON (anything else answers `415`), read as a stream. Parts: `file` (required), `mapping` (a JSON object of at most 2 KiB), `accountId` or `accountMap` (see "Where the rows go"), `settings` (a JSON object of at most 256 bytes), `categories` (see "Category mapping") and, for a Bilance file only, `duplicates` and `cutoffs` (see "Overlap and duplicates"). Each part may come once; an unknown part answers `400`. An upload has a read deadline of 5 minutes instead of the server's usual 30 seconds, so a 20 MiB file from a phone on a slow connection arrives. A file over 20 MiB answers `413`; the file is read up to that size and no further.

**Settings.** Optional overrides of what the parser detects, an object with the keys `delimiter` (`;`, `,` or a tab), `encoding` (`utf-8` or `windows-1252`), `dateFormat` (`dmy`, `mdy` or `ymd`) and `decimal` (`,` or `.`); a missing or empty key means "as detected". Any other value or key answers `400` ("De instellingen van het bestand kloppen niet."). They apply to every route: the wizard sends the same settings with the preview and with the import.

**Mapping.** An object with the keys `date` (the booking date), `valueDate`, `amount`, `counterparty`, `counterpartyFallback` (used when the `counterparty` cell is empty), `counterpartyIban`, `communication`, `note` (stored as the transaction's note, at most 200 characters), `category` and `subcategory` (the two parts of a source category; listed in the preview, stored with the row and mapped onto Saldo's categories, see "Category mapping"), `account` (the file's own account, an IBAN), `accountName` (the name of the file's account: "accounts from a column") and `currency`. Each value is the 0-based index of a column of the file, or `null` (or left out) when the file has no such column. `date` and `amount` are required. A column serves one field only. A missing required field, an index outside the file's columns, a column used twice or an unknown key answers `400`. `account` and `currency` are checks, not stored (see "Checks"); `category` and `subcategory` are stored as the two parts of the row's source category (columns `import_category` and `import_subcategory`, only when one of them is mapped) and decide its category through the mapping; the other fields are stored.

**Where the rows go.** Without `accountName` in the mapping: `accountId`, one account. With it: `accountMap`, a JSON object (at most 8 KiB, at most 50 names) of the file's account name to the id of one of the viewer's accounts, for example `{"Zichtrekening": 1, "Contant": 3}`; every name of a readable row needs an entry, else `400` ("Koppel elke rekeningnaam in het bestand aan een rekening.", without the name), and an unmapped name is never skipped silently. Both together, or neither in an import, answer `400`. Each name's rows become one batch on its account, all in one database transaction.

**Who.** `permission: edit` on every target account, whatever its kind (bank account fed by a sync, manual, savings). An import never touches balances, sync status or connections. It is audit-logged (`import_done`, once per batch).

### `POST /api/imports/preview` (0.3-6, 0.5-2)
Reads the file for the mapping step of the wizard and stores nothing. With only `file` (and perhaps `settings`) it answers what it found and a suggested mapping (the values are made up; the sample holds up to three rows):
```json
{
  "fileName": "argenta-2026.csv",
  "delimiter": ";",
  "encoding": "utf-8",
  "headers": ["Rekening", "Boekdatum", "Valutadatum", "Referentie", "Beschrijving", "Bedrag", "Munt", "Verrichtingsdatum", "Rekening tegenpartij", "Naam tegenpartij", "Mededeling"],
  "mapping": { "date": 1, "valueDate": 2, "amount": 5, "counterparty": 9, "counterpartyFallback": null, "counterpartyIban": 8, "communication": 10, "note": null,
               "category": null, "subcategory": null, "account": 0, "accountName": null, "currency": 6 },
  "preset": "argenta",
  "totalRows": 412,
  "sample": [["BE68 •••• •••• 4821", "17/11/2026", "17/11/2026", "20261117-0042", "Betaling Delhaize", "-24,99", "EUR", "16/11/2026", "BE83 •••• •••• 5615", "Delhaize", "Kaart 4471"]],
  "accounts": [],
  "categories": [],
  "counts": null,
  "errors": []
}
```
- `fileName` is the base name of the uploaded file (control and format characters such as bidi overrides dropped, at most 100 characters, `bestand.csv` when nothing is left). `delimiter` is `;`, `,` or a tab (`"\t"`). `headers` is the header row as cleaned (an empty header becomes "Kolom N", a repeated one gets "(2)"). `mapping` is the one sent, else a suggestion from the header names. `encoding` is the one read (`utf-8` or `windows-1252`), detected or as set. `preset` is `argenta` or `bilance` when the headers match that export (see "Argenta" and "Bilance"), else `null`. `totalRows` counts the data rows, readable or not. `sample` is the first three rows that have as many fields as the header, cells in header order, with every IBAN-shaped cell masked like any IBAN of the API (a text of that shape that is no IBAN is masked as well) and any card payment string reduced as described under "Bilance" (the card holder and card number never leave the server).
- With `mapping` it parses every row with it (nothing is stored, no account is needed) and also answers `accounts` and `categories`, and `errors` with the unreadable rows; `mapping` echoes the one sent. `accounts` lists, when `accountName` is mapped, each distinct account name of the readable rows with its row count, sorted by name: `[{"name": "Zichtrekening", "rows": 21}]`. `categories` lists, when `category` or `subcategory` is mapped, each distinct pair as two separate parts, never one joined string, with its readable rows and their total in cents, sorted by category then subcategory, and two hints (0.5-3): `[{"category": "Wonen", "subcategory": "Energie, nutsvoorzieningen", "rows": 3, "total": -14500, "saved": null, "suggestion": 12}]` (both parts empty is "no category"). `saved` is the viewer's own saved target of the pair for this source, `{"categoryId": 12}` or `{"categoryId": null}` for "leave uncategorised", `null` when none; `suggestion` is the id of a category guessed by name, `null` when nothing resembles the pair. Neither is applied by the server; the wizard shows them (as Opgeslagen and Voorstel) and sends the choice. More than 50 account names or 500 category pairs answers `400` (a wrong column). Both lists are `[]` otherwise. The web app asks once when it needs them and again after a change of the mapping or the settings.
- With **both** `mapping` and `accountId` (or `accountMap`) it also checks the file against the account(s) and fills `counts` and `errors` (an account without the mapping answers `400`). The web app asks again after every change of the mapping, the settings or the account. The other fields are as above; these two change:
```json
{
  "counts": { "rows": 412, "new": 380, "present": 29, "invalid": 3, "overlap": 41 },
  "errors": [{ "line": 57, "message": "Datum is ongeldig. Gebruik dd/mm/jjjj, dd-mm-jjjj, dd.mm.jjjj of jjjj-mm-dd." }]
}
```
- `counts` are those of a real import (the same code, rolled back, all accounts of an `accountMap` in one transaction, the numbers added up; with the part `categories`, as for the import, the choices are checked and applied in that rolled-back transaction), so this needs edit access to every account: hidden `404`, read-only `403`. `rows` is the number of data rows, `new` what an import would store, `present` what the account(s) already hold, `invalid` the rows that cannot be read or are refused; `rows = new + present + invalid`. `categorised` is how many of the `new` rows have a category after the import (from the choices, or from a rule of the account; the rest stay without). `overlap` is how many of the `new` rows are dated in the period the account already syncs: from the booking date of its earliest booked row that a sync brought (a row with a bank connection; imported rows do not count) up to today. `0` for an account without such a row. It counts the very rows `new` counts, so it never exceeds `new`, and it changes none of the other counts; the web app warns with it that these rows may duplicate synced ones (see "Duplicates"). Only the preview carries it, not the import's `batch` nor `GET /api/imports`. For a Bilance file the wizard shows the probable duplicates and the cutoff instead of this warning. `afterCutoff`, `probable` and `categoryTaken` (0.5-4, `0` for any other file) are described under "Overlap and duplicates"; with them `rows = new + present + invalid + afterCutoff + probable`. A Bilance file also answers `duplicates` and `cutoffs` next to `counts` (left out for any other file, and without `counts`). `errors` lists at most 20 of the invalid rows by line in the file, in line order; `counts.invalid` is the total. A file without a readable row gives `new: 0` here; the import itself refuses it.

### `POST /api/imports` (0.3-6, 0.5-2)
Parts `file`, `mapping` and `accountId` or `accountMap` (`400` otherwise), perhaps `settings` and `categories` (see "Category mapping"). Stores the readable rows in one database transaction, as one batch per account, and answers `201`:
```json
{
  "batches": [{ "id": 3, "source": "argenta", "fileName": "argenta-2026.csv", "accountId": 1, "createdAt": "2026-11-09T14:12:05+01:00", "imported": 380, "present": 29, "invalid": 3, "undoneAt": null }],
  "errors": [{ "line": 57, "message": "Datum is ongeldig. Gebruik dd/mm/jjjj, dd-mm-jjjj, dd.mm.jjjj of jjjj-mm-dd." }],
  "categorised": 0
}
```
- `afterCutoff`, `probable` and `categoryTaken` (0.5-4) sit next to `categorised`, added up over the batches: see "Overlap and duplicates". They are not part of the batches (nothing stores them; `GET /api/imports` has no such counts).
- `categorised` is how many of the imported rows have a category (from the choices or a rule; `0` for a file without category columns, unless a rule matched). `batches` has one batch with `accountId`, or one per account name of the file, in the order of each name's first row (before 0.5-2 the answer had a single `batch`). `source`: `argenta` or `bilance` when the header set matches that export, else `csv`. `imported`: rows stored. `present`: rows the account already held. `invalid`: rows skipped as unreadable or refused; the unreadable rows of the file count on the first batch. `errors`: at most 20, as in the preview.
- The same file twice makes second batches with `imported: 0` and every readable row counted as `present`.
- A file without a readable row stores nothing and answers `400` ("Geen enkele regel van het bestand kon gelezen worden. Er is niets geïmporteerd."); so does a file whose readable rows all belong to another account ("Dit bestand hoort bij een andere rekening dan de gekozen rekening."), and a file of several accounts into an account without an IBAN ("Dit bestand bevat meer dan één rekening. Kies een rekening met een IBAN of splits het bestand."). Neither makes a batch.

### `GET /api/imports` (0.3-6)
The import history: the batches of every account the viewer holds (read-only ones too), newest first, each in the `batch` shape above plus `undoneAt` (the time it was undone, `null` while it stands; also in the `POST` answer, always `null` there) and `run` (the lowest batch id of its file import among the batches the viewer can see, see "Undo"; only here); `[]` without any. An undone batch stays in the list, and so does a batch that brought nothing (`imported: 0`, e.g. the same file again): the history is honest, the web app shows the one muted as "Niets nieuws toegevoegd" without an undo. There is no paging: the list is as long as the imports are many.

### Errors
`400 invalid` (a Dutch message that never repeats cell text): a bad file (empty, not text, no delimiter, only a header line, UTF-16, more than 100 000 rows, more than 64 columns in the header or more than 64 delimiters in any row, a quote error in the header line, more than 50 account names or 500 category pairs), a bad mapping or settings (above), a bad account map (a name of the file without an account, `accountId` and `accountMap` together, an account without the mapping), a bad upload (no `file`, a part twice, an unknown part, either the mapping or the account missing in the import). `403 forbidden`: the account is read-only for the viewer. `404 not_found`: the account is hidden from the viewer, or `accountId` is not a positive number. `413 too_large`: the file is over 20 MiB. `415`: not multipart. `429` with `Retry-After`: more than 60 previews or 20 imports per user per hour. `503 unavailable`: two uploads (previews and imports together, any user) are already running ("Er loopt al een import. Probeer het over een minuut opnieuw."); it does not count towards the hourly limits.

### Checks per row
A row that fails is skipped and reported by its line in the file; the rest goes on. Nothing is stored before the whole body is read and parsed, and the batch and its rows are written in one database transaction, so an import is atomic.
- **Currency:** only EUR. A currency cell that is not `EUR` makes the row unreadable; without a `currency` column every row counts as EUR.
- **Account:** the `account` cell must be a valid IBAN. When the target account has an IBAN, a row whose own account is another IBAN is refused and counted as unreadable; its error shows that IBAN masked ("Rekening BE68 •••• •••• 4821 in het bestand is niet de gekozen rekening."). An empty cell is not checked. When the target account has **no** IBAN and the `account` cells name more than one distinct account (whatever the row order, unreadable rows in between or not), no row can be told apart: every readable row is refused and counted as unreadable, each with the error "Het bestand bevat rijen van meer dan één rekening, en de gekozen rekening heeft geen IBAN om ze uit elkaar te houden." (no IBAN in it); the preview answers `200` with `new: 0`, `present: 0`, `overlap: 0` and these errors, the import `400` (above). A file of one account (or without account cells) into an account without an IBAN imports as usual: there is nothing to check it against. With `accountName` mapped (Bilance has no IBAN) the IBAN guard does not apply: each row goes to the account its name is mapped to, and the other checks stay (access to every account, currency).

### What the parser reads
- Limits: 20 MiB, 100 000 data rows (blank lines do not count), 64 columns, 1 000 characters per cell (a longer cell makes its row unreadable). Before 0.5-2 they were 5 MiB and 20 000 rows. The file is read in one piece, up to the limit and never further (a larger upload is refused unread), and parsed in memory (several times the file size at its peak), and at most two imports run at the same time (a third answers `503`).
- Encoding: UTF-8 (a BOM is dropped), else Windows-1252; the `encoding` setting forces one of the two (invalid UTF-8 then shows as U+FFFD). A UTF-16 file (a UTF-16 byte order mark, or a NUL in one of the first two bytes) is refused with "Dit bestand is opgeslagen als UTF-16. Sla het op als CSV (UTF-8) en probeer opnieuw."; any other file with a NUL byte or more than 2% control characters is refused as not text.
- Delimiter: `;`, tab or `,`: the most frequent one on the header line (the first non-blank line; `;` wins a tie), or the `delimiter` setting. Excel's first line `sep=;` (or `sep=,`, `sep=` and a tab), exactly, sets the delimiter and is skipped; line numbers stay those of the file. Standard CSV quoting; white space before a field is dropped (so `, "text"`, as Bilance writes it, is a quoted field), except with a tab as delimiter. A row with another number of fields than the header is unreadable (empty trailing cells are tolerated), and so is a row with a quote error.
- Cell text is cleaned (control characters dropped, line breaks and runs of spaces become one space). Counterparty is cut at 140 characters, communication at 500. Cells are stored as data and never evaluated.
- Dates: `dd/mm/yyyy`, `dd-mm-yyyy`, `dd.mm.yyyy` (day and month with one or two digits) or `yyyy-mm-dd`, each optionally followed by a time of day (`00:00:00.000`, `14:30`) which is ignored; no two-digit years; from 1990-01-01 up to today (Brussels), so a future date makes the row unreadable. The `dateFormat` setting fixes the order of the three parts (`dmy`, `mdy` or `ymd`, any of the separators) instead of the two orders above. A value date or counterparty IBAN that cannot be read is left out, not an error.
- Amounts become integer cents, never floats. One sign (`+`, `-` or `−`) in front or behind; `€` or `EUR` in front or behind; digits with `.` and `,`; thousands groups of exactly three digits. A number that shows its decimal separator is read as shown (`1.234,56`, `1,234.56`, `12,5`). A single separator followed by exactly three digits (`1.234`) is decided per file, by the separator the other amounts of that column agree on, or by the `decimal` setting; when they show none, or both, the row is rejected as ambiguous. More than two decimals are accepted only when the extra ones are zeros. Rejected: two signs, other characters, an empty cell, more than 9 007 199 254 740 991 cents in absolute value (JavaScript's largest safe integer, so the web shows it exactly).

### Bilance
`preset: "bilance"` (and `source: "bilance"`) when the headers include Titel, Datum, Bedrag, Categorie, Subcategorie, Betalingskenmerk, Handelaar and Rekening(en) (Tag(s) and Notitie may be missing). The layout is read from one real export (spike S2, [0.5-1](../plan/v0.5-bilance-import/01-spike-bilance-csv.md)): UTF-8 without BOM, LF, `, ` (comma and space) between fields, text fields in quotes, dates `2026-11-02 00:00:00.000`, amounts `-170.00€` (minus in front, dot decimal, `€` behind; a leading `+` is read too), two category columns, the account as a name in `Rekening(en)` and no counterparty IBAN. Incomes, amounts of 1 000 or more, transfers, splits and a cell with several accounts were not in that sample: a cell with a comma or semicolon in `Rekening(en)`, a bad amount or a bad date is an unreadable row, never a guess. The suggested mapping is the generic one through the header names, with `Handelaar` as the counterparty, `Titel` as `counterpartyFallback`, `Betalingskenmerk` as the communication, `Notitie` as the note and `Rekening(en)` as `accountName`.
- **Counterparty:** `Handelaar` with every run of white space collapsed to one space (the export pads it), `Titel` when `Handelaar` is empty. Every column stays in the stored raw row (`raw_payload`), which no route returns.
- **Communication:** `Betalingskenmerk` as it is when it holds a structured `+++123/4567/89012+++`. A card payment string (it contains `|.|`: merchant, date `dd-mm-yyyy`, time, place, country, masked card number, merchant code and the card holder's name) is reduced to merchant, date and place, for example `Winkel Voorbeeld 02-11-2026 Antwerpen`. A string of another shape (not eight parts, or no `dd-mm-yyyy` second part) keeps its first part only. The card holder's name and the masked card number are never stored outside the raw row and never appear in a preview sample, a row error or the log. This holds for any file: a cell with `|.|` in the communication or the sample is reduced the same way.
- **Note and tags:** `Notitie` becomes the note of the transaction; `Tag(s)` only stays in the raw row.
- **Categories:** `Categorie` and `Subcategorie` are read as two parts per row, listed in the preview (`categories`) and mapped onto Saldo's category tree, see "Category mapping".

### Category mapping (0.5-3)
A source category is the pair (`category`, `subcategory`), two separate strings, never joined (names hold commas, `&` and ` / `). The mapping says where each pair goes in the shared category tree. It is **per user and per source** (`argenta`, `bilance`, `csv`; table `category_mappings`, unique per user, source and pair); another member never reads or changes it. A pair with an empty `subcategory` is the mapping of that main category alone. The target is a category id, or `null` for "leave uncategorised" (also what deleting the target category with `moveTo=none` leaves; a merge or a delete with a target moves the mappings along, see "Categories").

**The choices of an import.** `POST /api/imports` and `POST /api/imports/preview` take an optional part `categories`, a JSON array with one choice per pair of the file (a pair without a choice stays uncategorised and is not saved):
```json
[
  { "category": "Wonen", "subcategory": "Huur, hypotheek", "action": "map", "categoryId": 12 },
  { "category": "Winkelen", "subcategory": "Overig", "action": "create", "new": { "name": "Webwinkels", "parentId": null, "type": "expense", "icon": "👜" } },
  { "category": "Inkomen", "subcategory": "Loon", "action": "skip" }
]
```
- `action` is `map` (to the existing `categoryId`), `create` (a new category, `new.name`, with `new.parentId` for a subcategory, which takes its parent's type and colour and needs no `type`, or without it a main category of `new.type`, `expense` when empty, with `new.colour` optional, and an optional `new.icon`, one emoji) or `skip` (leave uncategorised). **Merge** is several pairs mapped to the same `categoryId`; several `create` choices with the same name, parent and type share one new category (what "per hoofdcategorie" needs).
- New categories are made by the same code and rules as `POST /api/categories` (names, uniqueness, icon), inside the database transaction of the import: a failed import, and every preview, leaves no category behind. Rows of a mapped pair get that `category_id` with origin `import` (never overwritten by rules, suggestions or "apply to similar"; only an explicit manual pick on that row replaces it). Rows of a skipped or unchosen pair stay without category and origin (account rules still apply to them, as for any new row). A row the account already held is not stored, so it gets nothing here.
- After a real import the choices are saved as the viewer's mapping for the source: an upsert per pair; saved pairs this file does not have are kept. A `skip` is saved too (`categoryId: null`), so the next preview shows it as saved.
- `400` for: an unknown `action`, a `categoryId` that does not exist or is missing for `map`, a name or icon the category rules refuse, a pair twice, more than 500 choices, unknown fields, and choices for a file whose mapping has no category column. A part over 256 KiB is `400` as well.
- Imported rows keep the two parts of their source category (`import_category`, `import_subcategory`; no route returns them) so a changed mapping can be re-applied. Rows of an import before 0.5-3 have none and are never touched by a re-apply.

### `GET /api/imports/mappings?source=bilance` (0.5-3)
The viewer's saved mapping for the source, `[{"category": "Wonen", "subcategory": "Huur, hypotheek", "categoryId": 12}]` (`categoryId` null: leave uncategorised), sorted by pair; `[]` when none. An unknown `source` is `400`.

### `PUT /api/imports/mappings?source=bilance` (0.5-3)
JSON body: an array like the answer above. Saves each entry as the viewer's own mapping (upsert per pair; pairs the body does not name stay) and answers `200` with the whole mapping. `400` for an unknown source, a `categoryId` that does not exist, a pair twice or more than 500 entries. It only changes the mapping; rows already imported change on a re-apply.

### `POST /api/imports/{id}/reapply-categories` (0.5-3)
Rewrites the category of the rows of one batch from the viewer's saved mapping for the batch's source, in one database transaction, and answers `200 {"changed": 4}`. It touches only rows the import categorised (origin `import`) and rows still without category and origin that came from a pair now mapped (a skipped pair), never a category set by hand, by a rule or by a suggestion, and never a split row. A pair now mapped to `null` clears the category and origin of its rows; a pair the mapping lacks leaves its rows as they are. Needs edit access to the batch's account: hidden or unknown batch `404`, read-only `403`. The mapping used is the viewer's own, whoever imported the batch.

### Undo (0.5-5)
An import can be reversed whole. Two routes, both on a batch id of the viewer; `?run=1` (`run` is `1` or absent, anything else is `400`) takes the whole **file import** the batch belongs to instead of the batch alone. A file that went to several accounts (0.5-2) makes one batch per account; those batches share the file hash, the creator and the creation second, and that is what a **run** is (no column: `GET /api/imports` answers `run`, the lowest batch id of the run). A run is always the viewer's part of it (0.6-2): its batches on accounts the viewer holds, and the batch named must be one of them; a member of a shared account who did not import the file sees, previews and undoes only the shared account's batch, never learns the id of a batch on someone else's account, and a hidden batch id answers `404` with or without `run`. The web app always uses `run=1`, so it undoes a file as one entry; per-account undo is the API without `run`.

#### `GET /api/imports/{id}/undo-preview[?run=1]` (0.5-5)
Counts what an undo would remove, changing nothing: `200 {"batches": 2, "rows": 28, "changed": 3, "categorised": 25}`. `rows` is every transaction of the batches that still stand; `categorised` those with a category; `changed` those the user changed after the import, defined as: a category set by hand (origin `manual`) or by confirming a suggestion (origin `suggestion`), or a split. A rule's category is not counted (rules also fire during the import itself) and neither is a note (an imported note cannot be told from a typed one). So `changed` is a floor, never an overcount.

#### `POST /api/imports/{id}/undo[?run=1]` (0.5-5)
Deletes the transactions of the batch (with `run`, of every batch of the run that still stands) and sets `undone_at`, in **one** database transaction, all or nothing; answers `200 {"batches": 2, "removed": 28}`. The batch rows stay for the history. Only rows with the batch's id are deleted: manual rows, synced rows and the rows of other batches are never touched. The splits and the "is a transfer" overrides of a deleted row go with it (`ON DELETE CASCADE`; those are the only tables that point at a transaction), and so do the notes and categories set on it. Audit-logged (`import_undone`: the ids and counts, nothing else).
- **Stays:** categories the import created; categories the import handed to **existing** transactions (0.5-4, `categoryTaken`: writes outside the batch, origin `import`); the saved category mapping of the viewer. An undo removes a user's own edits on the batch's rows too: that is the reason for the preview, which the web app shows before it asks.
- **Access:** edit access to the account of every batch involved. A batch that is unknown or on an account the viewer does not hold, `404`; a read-only account, `403` (for a run, one such account refuses the whole run). A batch that is undone already (`400` "Deze import is al ongedaan gemaakt."), or one that brought nothing (`imported: 0`, `400` "Deze import heeft niets toegevoegd, dus er valt niets ongedaan te maken."), `400`. With `run`, batches of the run that are undone or empty are left out; `400` only when none is left. The same errors apply to the preview.
- **After an undo** the same file imports again with all its rows: the exact rule compares with the rows the account holds, and the undone rows are gone. The sync's import rule only counts batches with `undone_at` empty, so it stops treating the account as one with imports once its last batch is undone.

### Overlap and duplicates (0.5-4)
The Bilance history overlaps what the bank already synced. Two things apply to a **Bilance file only** (`source: "bilance"`): a **cutoff** and the matching of **probable duplicates**. A generic or Argenta file keeps the exact rule of "Duplicates" and nothing else, because the generic import is also the fallback after a failed sync, which a cutoff at the first synced date would block. Sending `duplicates` or `cutoffs` with such a file answers `400` ("Een afkapdatum en de keuze voor dubbels gelden alleen voor een Bilance-bestand.").

**Order, per account part of the file.** (1) Rows booked on or after the account's cutoff are skipped and counted in `afterCutoff`; they are not matched at all, so a duplicate on or after the cutoff is never listed. (2) The rows left are matched with the booked rows the account holds, once per stored row: a row that equals one exactly (booking date, amount, counterparty and communication, counted per occurrence: the rule of "Duplicates") is `present`; then each row left that matches a stored row *not yet matched* fuzzily is a **probable duplicate**. (3) Probable duplicates are skipped (`probable`) unless their line is included; the rest is stored.

**Fuzzy rule.** Same account, same amount (exactly, so the same sign), booking dates at most one day apart, and a similar counterparty: equal after normalising (lower case, accents folded, punctuation as a space, words that are only digits and the words `be`, `bv`, `bvba`, `nv`, `sa`, `sprl`, `vzw` and `ab` dropped), or one contains the other as whole words (the shorter at least 4 characters), or at least half of the larger name's words are shared words of 3 letters or more. A name without words matches nothing. Only booked stored rows count, from any source. A stored row is matched at most once, by the exact or the fuzzy rule, so one stored row never swallows several rows of the file: rows go in file order, the closest date then the oldest stored row wins. The sync does not use the fuzzy rule (it keeps the exact one): two real payments of one amount a day apart would be merged.

**Cutoff.** The part `cutoffs`, a JSON object (at most 8 KiB) of an account id (a decimal string, one of the import's target accounts) to a date `yyyy-mm-dd` or `null`: `{"1": "2025-11-01", "3": null}`. Rows of that account with a booking date **on or after** the date are skipped; an account without an entry, or with `null`, has no cutoff. A bad date or key, or an account that is not in the import, answers `400` ("De afkapdatums kloppen niet. Geef per rekening een datum als jjjj-mm-dd, of null voor geen."). The preview suggests the date: `cutoffs: [{"accountId": 1, "suggested": "2025-11-01"}]`, per target account, the booking date of the account's earliest booked row that a sync brought (a row with a bank connection; imported rows never count), `null` for an account without one. The server never applies the suggestion by itself; the wizard sends it as the default and lets the user change or clear it.

**Probable duplicates.** A preview with counts answers `duplicates: {"total": 2, "items": [...]}`: `total` is how many were found (included or not), `items` the first 200 in file order, each:
```json
{ "line": 26, "accountId": 1, "date": "2026-10-18", "amount": -1199, "counterparty": "SPOTIFY AB", "note": "",
  "source": ["Winkelen", "Overig"], "category": { "name": "Streaming", "icon": "📺", "colour": "c5" }, "takes": false,
  "existing": { "id": 412, "date": "2026-10-17", "amount": -1199, "counterparty": "Spotify", "communication": "Spotify Premium",
                "category": { "name": "Abonnementen", "icon": "🔁", "colour": "c5" }, "imported": false } }
```
`line` is the line of the file (the header is line 1; stable within one file) and identifies the row; `counterparty` and `note` are the stored forms (the card holder and card number never appear; no raw row is returned); `source` the file's category and subcategory; `category` the Saldo category the row gets through the `categories` choices, `null` for none; `takes` is true when the stored row has no category and no split parts, so it takes `category` if the row is skipped; `existing.imported` tells a row of an earlier import from a bank row. Only for a Bilance preview of a file with `counts`; left out otherwise.

The part `duplicates`, `{"include": [26, 31]}` (at most 5000 line numbers, each 1 to 16 777 216), names probable duplicates to import anyway, as normal rows with their mapped category. A line that is not a probable duplicate is ignored; a non-integer, a number out of range, an unknown key or too many answers `400` ("De keuze voor de dubbels klopt niet."). The preview accepts it too (the counts then treat those rows as `new`), but the wizard asks the preview without it and works the effect out from the listed rows, so a click asks the server nothing.

**Category taken over.** A skipped probable duplicate whose stored row has no category and no split parts gives that row the category its own row would have got (through the `categories` choices), with origin `import`, in the import's database transaction: one guarded write, `categorise.Assign` with origin `import`, which only fills a row with no category and never touches a manual, rule, suggestion or earlier import category or a split row. The count is `categoryTaken`. A preview does the writes and rolls them back. These writes are on existing transactions, outside the new batch.

**Counts** (preview `counts` and import answer; `0` for any other file): `afterCutoff` rows skipped by the cutoff, `probable` probable duplicates found and skipped (not the included ones, which are in `new`), `categoryTaken` stored rows that took the file's category. `present` stays the exact matches.

### Argenta
`preset: "argenta"` (and `source: "argenta"`) when the headers include Boekdatum, Valutadatum, Referentie, Bedrag, Munt, Naam tegenpartij and Mededeling (case, accents and punctuation ignored). The header layout of the export is Rekening, Boekdatum, Valutadatum, Referentie, Beschrijving, Bedrag, Munt, Verrichtingsdatum, Rekening tegenpartij, Naam tegenpartij, Mededeling, known from a spreadsheet view of an export. **The delimiter, date format and amount format of the real file are not verified.**

The preset only names the source; the mapping is the generic suggestion: Boekdatum is `date`, Valutadatum `valueDate`, Bedrag `amount`, Naam tegenpartij `counterparty`, Rekening tegenpartij `counterpartyIban`, Mededeling `communication`, Rekening `account`, Munt `currency`. Referentie, Beschrijving and Verrichtingsdatum are not mapped: they are kept only in the stored raw row (`raw_payload`, every cell of the row by header name).

### Duplicates
Imported rows are stored as booked rows through the sync's key path, with the batch id and no entry reference.
- **At import**, a row counts as `present` and is not stored when the account already holds a booked row of the same content: booking date, amount, counterparty and communication all equal (the texts compared without regard to case or spacing), from any source, the sync or an earlier import. It is count-aware: k equal rows in the file against m stored rows make the first min(k, m) present and import the rest, so a second purchase of the same amount on one day is not lost. Pending rows are not compared: a pending row of the same content does not block the booked one, which is stored next to it; the sync removes the pending row once the bank no longer reports it as pending. Fuzzy matching (a day apart, similar names) and the import cutoff are for Bilance files only (0.5-4, "Overlap and duplicates"); they do not apply here.
- **In the sync**, for an account that has an import batch which brought rows, a booked bank row with the same content as a stored row is not stored again, also when its entry reference is new. Per content group of a fetch, only as many rows with a new key go in as the fetch holds more than the account stores of that content: repeating a fetch adds nothing, and a fetch with one more stores exactly that one. Accounts without imports, and pending rows, sync as before.

## Categories (phase 0.4-1)

One category tree shared by every user (analysis 4.2): names, types, colours and icons, never amounts. Anyone signed in may add, rename, move, recolour and remove a category, for everyone. Counts only ever cover the viewer's own transactions.

**Default tree.** On the first start of a database without categories the server adds the Dutch default set of the design (`categorise.Defaults`): expense tops Wonen (`c1`: Huur, Energie, Internet en tv, Verzekeringen), Boodschappen (`c2`: Supermarkt, Bakker), Vrije tijd (`c3`: Uitgaan, Sport, Cultuur, Vakantie), Vervoer (`c4`: Brandstof, Openbaar vervoer, Onderhoud), Abonnementen (`c5`: Streaming, Telefoon), Overig (`c6`); income tops Salaris, Terugbetaling, Bijdrage, Overig inkomen (`soft`). Ids: the expense tops 1–6, the income tops 7–10, then the subcategories in that order. It happens once (`app_settings.categories_seeded`): a database that already has categories only gets the marker, and removing every category never brings the defaults back. Demo mode uses the same tree plus Sparen (0.8-0a, see below).

**Shape.** Two levels: a top category and its subcategories. A subcategory has the `type` and `colour` of its parent. **Colours (0.5.1).** `colour` is one string, the *effective* colour in every payload that shows a category (the tree, transactions and split parts, the backfill preview, the import duplicate list): one of `c1` … `c16` (16 pastels; a colour may repeat), `soft` (the income green) or a custom `#rrggbb` (the server lowercases it; `#fff`, `red`, 8-digit hex and anything else answer `400`). Any top category, expense or income, may take a pastel or a hex; `soft` is only for income (the default of income tops, `c6` is the default of expense tops). Storage: migration `0010_category_tint.sql` only adds the nullable column `categories.tint`, because the `CHECK` on `colour` (`c1` … `c6`, `soft`) cannot be widened without a table rebuild, which with foreign keys on would cascade-delete rules, splits, budgets and mappings. A legacy key is stored in `colour` with `tint` NULL; `c7` … `c16` and a hex are stored in `tint` with `colour = 'c6'`; reads return `COALESCE(tint, colour)`. Existing rows keep their colour. Every colour write sets both columns through one helper; a subcategory always has its parent's effective colour.

**Saving ("Telt als gespaard", 0.8-0a).** A top category of type expense may count as saved: `saving: true`. What is booked in it (and in its subcategories) is Gespaard in `GET /api/reports/months`, never an expense. Stored in `categories.saving` (migration `0015_category_saving.sql`, `0` or `1`); only a top expense category stores `1`. A subcategory never stores it and shows its parent's value; income categories cannot carry it. Moving a top category under another one drops its own flag (it inherits the new parent's), a subcategory moved to the top starts at `false`, a type change to income clears it; removing or merging a category does not move it. Like name and colour it is shared: every signed-in user may change it. Budgets (0.8-1) only exist on a top expense category that is not saving: setting the flag (also on the subcategories' budgets), moving a category under a saving parent and turning it income delete that category's budget rows; a top moved under another top adds them there (0.9.2-7). Demo mode adds one empty saving category, Sparen (id 26, `c9`, 🏦), after the defaults.

**Icons (CAT-6, emoji since 0.5.1).** Every category, top or sub, may carry an `icon`: one emoji, such as `"🏠"`, `"👨‍👩‍👧"`, `"🇧🇪"` or `"1️⃣"`, chosen in the web's picker or typed or pasted from the phone's emoji keyboard. `categorise.ValidIcon` (`server/internal/categorise/icons.go`) accepts a string that is trimmed, 1 to 64 bytes of valid UTF-8 (a skin-toned ZWJ family such as 👨🏽‍👩🏽‍👧🏽‍👦🏽 is 41 bytes), without ASCII letters, spaces or control characters, with ASCII digits, `#` and `*` only as a keycap (followed by U+FE0F or U+20E3) and at least one rune of U+00A9 or higher; it does not count graphemes (the web enforces one with `Intl.Segmenter`, which is enough while only the web writes icons). The icon is chosen per category (a subcategory does not inherit it); the colour is never chosen per subcategory, it stays that of the main category. `null` means none: the client shows `🏷️`. Migration `0007_category_icons.sql` added the nullable column; `0009_category_emoji.sql` turned the 49 line-icon names of 0.5.0 and earlier (home, cart, car, ...) into their emoji and cleared any other plain-ASCII value (a renamed category without a known icon stays `null`). A new database gets its icons from `categorise.Defaults`.

### `GET /api/categories` (0.4-1)
The whole tree, flat, in tree order: the expense tops by `sort_order`, each followed by its subcategories, then the income tops likewise.
```json
[
  { "id": 1, "name": "Wonen", "type": "expense", "colour": "c1", "parentId": null, "icon": "🏠", "count": 0, "saving": false },
  { "id": 11, "name": "Huur", "type": "expense", "colour": "c1", "parentId": 1, "icon": "🏠", "count": 12, "saving": false }
]
```
`type`: `expense` | `income`. `icon`: one emoji or `null`. `saving`: the effective "Telt als gespaard" (a subcategory shows its parent's). `count` is the number of the **viewer's own** transactions (on accounts the viewer holds) in this category, not including its subcategories; another user's transactions never count. Since 0.4-3 a split transaction counts once under each category it has a part in (two parts in one category count once) and no longer under its own hidden category. `archived` (0.9.2-6, always present): the category is archived; it stays in the list (reports, Overzicht and Transacties look names up by id) and this flag is the **only** place any client or later server code learns it (pickers leave archived categories out).

**Archive (0.9.2-6, migration `0023_category_archive.sql`).** `categories.archived_at` is `NULL` for a live category, else the time it was archived; the unique name index covers live categories only, so a live category may take the name of an archived one. Archiving a top archives its live subcategories with the same stamp; restoring the top restores exactly those (a sub archived on its own earlier stays archived). A live category never has an archived parent. What pauses, for **every user** (also rules and budgets of other users and of accounts the actor cannot see; no notice is sent, the 0.9.2-11 dialogs say it): rules into it (sync, import, "Regels toepassen" and the previews skip them; `GET /api/rules` still lists them), its budget rows (`GET /api/planning/budgets`, the forecast and Overzicht's reference leave them out, so spending in it is planned on the average), its suggestions and backfill groups (confirming one is `404`), and saved import mappings to it (`GET /api/imports/mappings` leaves the pair out, re-applying skips it; the row stays). Nothing is deleted; restoring resumes all of it. Recurring items keep their `categoryId`. **Known limits:** an archived top's budget also leaves the **past** months of Overzicht's reference (one loader); an item of an archived top counts in no budget, yet the web does not list it under "Zonder categorie".

**Guards** (`400 invalid` "Die categorie is gearchiveerd.") on every write that **names** an archived category: a manual category, a new split part (a part that keeps the category a stored part has is accepted), a rule's `categoryId` on create and PATCH (a PATCH of a paused rule's conditions or priority is accepted), the rule preview, an import mapping or import choice, a recurring item's `categoryId` (an item that keeps a stored archived category stays editable), "apply to similar" of a row in one, and a merge or delete target. A budget answers "Een gearchiveerde categorie heeft geen budget.", a new or moved subcategory under an archived top "Die hoofdcategorie is gearchiveerd.", `POST /api/rules/{id}/apply` of a paused rule "Die categorie is gearchiveerd. Zet haar terug om de regel toe te passen."

### `POST /api/categories` (0.4-1)
A top category `{"name": "Huisdieren", "type": "expense", "colour": "c3", "icon": "🐾"}` (`colour` optional: `c1` … `c16`, a `#rrggbb` or, for income, `soft`; default `c6` for expense, `soft` for income) or a subcategory `{"name": "Dierenarts", "parentId": 3, "icon": "💊"}` (`type` or `colour` with `parentId` answers `400`). `icon` is optional on both (absent, `null` or `""` = none). `saving` (boolean, optional, default `false`): `true` only on a top expense category. Answers `201` with the category as in the list (`count` 0). It goes last among its siblings (`PUT /api/categories/order` reorders them, 0.9.2-8). There is no copy route: the web copies a category by creating a subcategory with the same name and icon, no budget.

### `PATCH /api/categories/{id}` (0.4-1)
Any of `name`, `parentId` (a top category's id, or `null` to become a top category), `type` (only for a category that is, or with `parentId: null` becomes, a top category without subcategories; a new type takes its default colour unless `colour` is sent too) `colour` (top categories only, expense or income; `c1` … `c16`, `soft` for income, or `#rrggbb`) `icon` (any category; one emoji, or `null` or `""` to clear it; leaving it out keeps it) and `saving` (boolean; `true` only for a category that is, or becomes, a top expense category; `false` is always accepted). Moving under a parent adopts its type and colour (a moved subcategory may change type, as the design's "Plaats" select allows). Recolouring a top category recolours its subcategories. A top category that becomes a subcategory adds its budget to the new top's (0.9.2-7, "Budgets on merge and move" below; before 0.9.2-7 it was deleted). Answers the category; an unknown id `404`.

**`archived` (0.9.2-6).** `{"archived": true}` archives, `{"archived": false}` restores, optionally with `name` to restore under another name; both are audit-logged (`category_archived`, `category_unarchived`: `category=<id>`), as is a `PATCH` that names `parentId` (`category_moved`: `category=<id> parent=<id|none>`; the web sends it only for a real move), 0.9.2-8. Any other field next to it answers `400` "Archiveren kan niet samen met een andere wijziging."; any change of an archived category without `archived: false` answers `400` "Zet de categorie eerst terug.". Archiving an archived category, or restoring a live one, is a `200` that changes nothing. Restoring a subcategory whose top is archived answers `400` "Zet eerst ‘<top>’ terug."; a name a live sibling has the `400` "Er is al een categorie ‘<name>’ op die plaats." Blocking rules ("Verplaats eerst de subcategorieën", the type change, the merge of a top with subcategories into a subcategory) count **live** subcategories only: archived ones go along with their top (a top moved under another one takes them along as subcategories of the new top; a deleted one takes them with it, their rows go to the same target; a merged one merges or re-parents them, see the merge).

**Recurring items (0.9.1-3).** Every change here also sets the `categoryId` of every recurring item back to `null` ("Zonder categorie") whose category no longer fits its kind, in the same transaction: an expense item loses a category whose top turned income or now counts as saved (the flag set on it, or a saving parent), a saving item one whose top no longer counts as saved. A subcategory moved under **another top** keeps its items: their costs move into the new top's total (the budget rows of the moved category itself are deleted as above, the items' category is not touched).

**Names** are trimmed with runs of white space collapsed, 1–60 characters, no control characters. Commas, ampersands, slashes, quotes and any other punctuation are plain data (Bilance's names look like `Energie, nutsvoorzieningen` and `Eten & Drinken`): never split, stripped or refused. A name is unique per parent, case-insensitively (two top categories share the parent "none", whatever their type).

**Errors** (`400 invalid`, Dutch): an empty, too long or control-character name; a name a live sibling already has ("Er is al een categorie ‘<name>’ op die plaats.": a plain `400`, there is no `409`; on a move, a promote, a restore or a copy the web turns it into the choice "Samenvoegen" (`POST …/merge`) or "Andere naam", 0.9.2-11); a parent that does not exist, is itself a subcategory or is the category itself; moving a category that has subcategories under another one ("Verplaats eerst de subcategorieën. Saldo heeft twee niveaus."); a type change of a subcategory or of a top with subcategories; a colour for a subcategory, a colour that is not `c1` … `c16`, `soft` (income only) or `#rrggbb` ("Kies een kleur uit het palet of een eigen kleur (#rrggbb)."); an icon that is not one emoji ("Kies een icoon uit de lijst.", for example a word such as `home`); `saving: true` on a subcategory ("Een subcategorie telt mee via haar hoofdcategorie.") or on an income category ("Een inkomstencategorie kan niet als gespaard tellen."); an unknown field.

### `DELETE /api/categories/{id}?moveTo=<categoryId>|none` (0.4-1, redesigned in 0.9.2-7)
Deletes a category for everyone and says where its transactions go; `moveTo` is required (`400` without it, like `history=` of a bank link). One database transaction, then `204`; audit-logged (`category_removed`, ids only); an unknown id `404`. A top category **with subcategories** is deleted together with them (the whole branch, archived subcategories included): the target is the target of the whole branch.
- `moveTo=<id>`: a live category of the same type that is not the category itself nor one of its subcategories (`400` "Die categorie bestaat niet.", "Kies een andere categorie dan deze.", "Die categorie is gearchiveerd.", "Kies een categorie buiten deze hoofdcategorie.", "Kies een categorie van hetzelfde type."). The transactions of **every user** move to it, keeping their origin (a manual choice stays manual, a rule's stays `rule` but its `rule_id` becomes `null` with the deleted rule); split parts, saved import mappings (the user's choice "this source category is that one" still holds) and recurring items (0.9.1-3: they follow, except that an expense item whose new category counts as saved, or a saving item whose new category does not, falls back to "Zonder categorie") move with them. The branch's **rules, budgets and suggestions are deleted**, of every user: also other users' private rules and budgets on accounts the actor cannot see (no count of them is ever answered; to keep the rules, merge instead). The viewer is never told how many transactions of others moved.
- `moveTo=none`: the transactions become uncategorised (category, origin and rule cleared), the branch's rules, budgets and suggestions are deleted, its recurring items (0.9.1-3) lose their category ("Zonder categorie") and its mappings become "leave uncategorised". Refused (`400` "Een gesplitste transactie gebruikt deze categorie. Kies een andere categorie.") while a split part uses a category of the branch: a split part cannot be uncategorised.

Since 0.9.2-9 a delete (and a merge) also writes a **category notice** for every other user, in the same database transaction (a refused or failed change tells nobody); see `category` under `GET /api/alerts`. In-app only: no push and no e-mail. Archive, restore, move, copy, rename and order send none.

### `POST /api/categories/{id}/merge` (0.9.2-7)
Body `{"into": <categoryId>}`. Merges the category into another for everyone, in one database transaction, and answers `200` with the target as `GET /api/categories` shows it (the count is the viewer's own; no count of moved rows). The source may be archived (clean-up); the target must exist, be live, differ from the source, have the same type and not be one of the source's subcategories (the `400` messages of `DELETE` with a target); an unknown source is `404`. A top with live subcategories merges only into another **top** ("Voeg een hoofdcategorie met subcategorieën samen met een andere hoofdcategorie."): each of its subcategories, live or archived, that meets a live subcategory of the target with the same name (case-insensitively) is merged into it, every other one moves under the target with its type and colour (an archived one stays archived); a top whose subcategories are all archived, merged into a subcategory, takes them into it. Everything of **every user** moves: transactions (keeping origin and rule), split parts, rules (also private ones), recurring items (re-checked as above), saved import mappings and suggestions (a decision the target already has for that user and key stays the target's). Budgets add up (below). A name clash on a move is still the `400` of `PATCH`; the web offers this merge into the same-named category instead. Audit-logged (`category_merged`, ids only).

### `PUT /api/categories/order` (0.9.2-8)
Saves the order of one set of siblings, for everyone (the tree is shared; any signed-in user may call it). Body `{"parentId": null, "type": "expense", "ids": [26, 6, 5, 4, 3, 2, 1]}` for the tops of a type, or `{"parentId": 3, "ids": [20, 19, 18, 17]}` for the subcategories of a top; `type` goes with `parentId: null` and only there (`400` "De gegevens kloppen niet." otherwise, also for an unknown field). `ids` is exactly the **live** siblings of that set, each once, first to last: a missing, extra, duplicated or unknown id, or one of another set, answers `400` "De lijst met categorieën is veranderd. Laad ze opnieuw." and changes nothing (the tree changed meanwhile: load it again); a `parentId` that is no live top answers the `400` of `POST /api/categories` ("Die hoofdcategorie bestaat niet.", "Saldo heeft twee niveaus: …", "Die hoofdcategorie is gearchiveerd."); more than 500 ids `400` "Er zijn te veel categorieën om te ordenen.". The siblings get `sort_order` 1…n in that order; archived siblings follow as n+1… in their old relative order, so a restored category lands after the live ones. One database transaction; the same order again changes nothing. Answers `200` with the full `GET /api/categories` list (the viewer's counts). Not audit-logged (an order is not an event).

**Budgets on merge and move (0.9.2-7).** Budgets live on top expense categories that do not count as saved. When such a top is merged into a category (or moved under a top, see `PATCH`), its budget is **added** to the budget of the receiving top (the target, or the target's top), per account (every account, also the ones the actor cannot see) and per month as step functions over `fromMonth`: at every month where either side starts a row, the result is the sum when **both** sides have an amount in effect, and "no budget, use the average" when either has none (no row yet or a `null` row): the merged category then runs on the average of its merged history, because an average is not a budget of 0. A result equal to the previous one is not stored again, a leading "average" stores nothing and a `null` row is stored only right after an amount (as `PUT /api/planning/budgets`). So a merge can take the receiving top's budget away on an account where the source had none. The paused budget of an **archived** source is not brought back: it is deleted and the receiver keeps its own. A source that cannot hold a budget (a subcategory, an income or saving category) leaves the receiver's budget as it is; a receiver that cannot (income or saving) gets nothing and the source's rows are deleted.

Merge, delete and archive change **other users'** rules, budgets and suggestions too (the tree is shared); no response counts them.

## Rules (phase 0.4-2)

A rule gives transactions a category without the user doing anything (analysis 4.2). Conditions, all optional and ANDed, at least one required:
- `counterparty` (at most 140 characters): `counterpartyExact: false` means "contains", `true` "equals". Compared on normalised text: lower case, Latin diacritics folded (`é` is `e`), runs of white space collapsed and trimmed, so `Winkel Voorbeeld   Antwerpen` contains `winkel voorbeeld`.
- `counterpartyIban`: equal to the transaction's counterparty IBAN. Stored normalised (upper case, letters and digits); any value of 8–34 letters and digits starting with two letters is accepted, without a check-digit test. Shown masked like every IBAN (`"••••"` for a value shorter than an IBAN).
- `communication` (at most 200 characters): with `communicationRegex: false` "contains" (normalised as the counterparty), with `true` a Go RE2 regular expression, matched case-insensitively against the communication with its white space collapsed (not diacritic-folded). A pattern that does not compile answers `400` ("Deze reguliere expressie klopt niet."). RE2 runs in time linear in the input (no catastrophic backtracking); a rule reads at most the first 1 000 characters of a communication.
- `amountMin` / `amountMax`: cents, compared with the **absolute** amount (as the design: amounts without sign), inclusive, both ≥ 0 and `amountMin ≤ amountMax`.

**Owner.** `accountId`: an account rule, seen by every member of the account and changed by those with `permission: edit`; `accountId: null` (or left out): a user rule of the viewer, seen and changed only by the viewer. At most 200 rules per owner.

**Which rules apply to a transaction**: the rules of its account, plus the user rules of the account's member when the account has exactly one member (a personal account). A user rule never applies to an account with more than one member, and the rules of another user never apply to, nor show in, the viewer's data.

**Priority** `priority`: an integer 0–1000, default 0. A **higher** priority wins; on a tie the newest rule (highest id). The evaluation order is `priority` DESC, `id` DESC everywhere.

**Precedence** (analysis 4.2): a manual choice > the highest-priority matching rule > a learned suggestion. A transaction holds one category, the same for every member of its account, with its origin (`manual` | `rule` | `suggestion` | `import`) and the rule that set it. Rules only ever change a transaction without split parts that has no category or one set by a rule or a suggestion: a manual choice, a category from a Bilance import (`import`) and a split are never touched.

**When rules run**
- On every **new** transaction, before it is stored: in a sync (the nightly job, "Sync now", the link callback, also pending rows) and in a CSV import (also in the preview, which stores nothing). Stored transactions are not re-evaluated by a sync or an import.
- On demand: `POST /api/rules/apply` (all rules), one rule with `POST /api/rules/{id}/apply` (0.4-4), and one rule through "apply to similar" (`POST /api/transactions/{id}/similar`, 0.4-3).
- Creating, changing or deleting a rule does not run it. Deleting a rule keeps the categories it set (origin stays `rule`, `rule_id` becomes `null`).

### `GET /api/rules` (0.4-2)
The rules the viewer can see, in evaluation order:
```json
[
  { "id": 3, "accountId": 4, "priority": 5, "counterparty": "Colruyt", "counterpartyExact": false,
    "counterpartyIban": null, "communication": null, "communicationRegex": false,
    "amountMin": 2000, "amountMax": 20000, "categoryId": 2, "permission": "edit" }
]
```
`permission` is the viewer's on the account (`read` for a read-only member, who sees the rule but cannot change it); a user rule is always `edit`.

**`applied=1`** (0.9.2-8, opt-in; any other value is ignored): every rule also carries `"applied"`, the number of the **viewer's own** transactions (on accounts the viewer holds) whose `rule_id` is that rule, `0` when none (never left out): `{"id": 3, …, "permission": "edit", "applied": 12}`. A transaction a person re-categorised by hand no longer counts (a manual choice clears its `rule_id`). A user rule counts rows on the viewer's personal accounts, an account rule the rows of its account, so members of a shared account read the same number; nothing of another user's accounts enters. One grouped query, not one per rule. Without the flag the answer is byte for byte what it was (the other routes that answer a rule never carry it).

### `POST /api/rules` (0.4-2)
Body with the fields above (except `id` and `permission`); `categoryId` is required and must exist. Answers `201` with the rule. Another user's account (or an unknown one) answers `404`, a read-only account `403`.

### `PATCH /api/rules/{id}` (0.4-2)
Any of the fields; a field left out stays, `null` (or `""` for a text) clears that condition, and at least one condition must remain. The owner (`accountId`) cannot change (`400`). A rule the viewer cannot see answers `404`, one of a read-only account `403`. Answers the rule.

### `DELETE /api/rules/{id}` (0.4-2)
`204`; `404` and `403` as for `PATCH`.

### `POST /api/rules/apply` (0.4-2)
No body. Runs the rules over the stored transactions of every account the viewer holds with `permission: edit` and answers `200 {"updated": 3}`: the number of the viewer's transactions whose category changed. A transaction no rule matches keeps what it has (it is never cleared). Running it again answers `{"updated": 0}`.

### `POST /api/rules/preview` (0.4-4)
The live preview of the rule editor ("Past op N transacties"); it writes nothing. Body: a draft as for `POST /api/rules`, plus an optional `ruleId` (the rule being edited). `categoryId` may be left out (or `null`): then nothing changes and `changes` is 0.
```json
{ "matches": 14, "changes": 3, "skipped": { "manual": 0, "import": 0, "split": 0, "rule": 0 } }
```
- The scope is the draft's owner, as for a stored rule: an account rule covers its account, a user rule every account where the viewer is the only member and has edit. Only those rows of the viewer count (pending rows too); another user's rows, and a shared account's rows for a user rule, never do.
- `matches`: the rows that match the conditions, whatever their category, split or not. `changes`: the rows whose category applying the rule would change. `skipped`: as for "apply to similar" (`manual`, `import`, `split`, `rule`: open to rules but another rule outranks the draft); a row that already has the draft's category counts in none of them.
- The draft competes with the owner's other rules as if it were stored: without `ruleId` it wins priority ties (like a rule created now); with `ruleId` it takes that rule's place (that rule leaves the competition, the draft keeps its id).
- With `ruleId` and no `counterpartyIban` key, the draft uses the stored rule's IBAN, because the editor only has it masked and cannot send it back; `counterpartyIban` as a value replaces it, `null` or `""` clears it. Without `ruleId` a missing key means no IBAN condition, as for `POST /api/rules`.
- Checks as `POST /api/rules` (`400` for a missing condition, a pattern that does not compile, an unknown category and so on), except that the category may be missing. `accountId` of an account the viewer cannot see answers `404`, of a read-only one `403`. `ruleId` must be a rule the viewer can see (`404`) and edit (`403`) with the draft's owner (`400` "De eigenaar van een regel verandert niet. Maak een nieuwe regel.").
- The preview runs the same engine as "apply to similar" and `POST /api/rules/{id}/apply` (`categorise.Plan`), so applying the stored rule afterwards changes exactly `changes` rows when nothing changed meanwhile.

### `POST /api/rules/{id}/apply` (0.4-4)
No body. Runs only this rule over its scope (see the preview) in one database transaction, through `categorise.Assign`: manual, imported and split rows are never changed, and a row where another rule outranks this one keeps what it has. Answers `200 {"updated": 3, "skipped": {"manual": 0, "import": 1, "split": 0, "rule": 0}}`; `updated` counts the rows whose category changed, `skipped` as in the preview. Running it again answers `updated: 0`. `404` and `403` as for `PATCH`.

### `PUT /api/rules/order` (0.4-4)
Body `{"ids": [5, 3, 9]}`: every rule the viewer can **edit**, top first (the order of `GET /api/rules` without the read-only rules). Answers `200` with the full `GET /api/rules` list, in which the editable rules now stand in this order.
- Exactly that set: a rule missing, added, unknown, someone else's, read-only or listed twice answers `400` "De lijst met regels is veranderd. Laad ze opnieuw." and changes nothing (the list changed meanwhile: load it again).
- New priorities: the current priorities of those rules sorted from high to low, v0 ≥ v1 ≥ … (n rules), become p0 = max(v0, n−1) and p_i = max(n−1−i, min(v_i, p_(i−1) − 1)). So distinct priorities stay the same set of values (a pure permutation), ties (such as the default 0) are broken, down to 0 at the bottom, and nothing goes below 0 or above 1000 (more than 1001 editable rules answers `400`).
- Rules the viewer cannot edit (a read-only account's) keep their priority, so they may end up in another place among the reordered ones; another user's rules are never touched.
- One database transaction; the same order again changes nothing.

**Errors** (`400 invalid`, Dutch): no condition, a text or pattern too long or with control characters, a pattern that does not compile, an IBAN that is not 8–34 letters and digits starting with two letters, a negative amount or `amountMin > amountMax`, a priority outside 0–1000, a missing or unknown category, the 201st rule of an owner, an unknown field.

## Transfers (phase 0.6-3)
Computed **per viewer at query time** (analysis 5.2); only the override is stored. A transaction is a transfer for the viewer when it has an **other side** among the accounts the viewer can see (`account_access`), unless the viewer's override says otherwise:
- (a) its counterparty IBAN is the IBAN of another account the viewer can see (a bank account or a manual account with a registered IBAN); else
- (b) a **booked** row on another account the viewer can see has the opposite amount (not 0) in the same currency, booked at most 3 days before or after it (the row itself may be pending). A pair whose IBANs contradict it does not count: when the row names a counterparty IBAN and the other account has a different registered IBAN, or the other row names a counterparty IBAN and this row's account has a different one (Partner's contribution from her own IBAN never pairs with Bert's contribution of the same amount). Of several candidates the closest date wins, then the lowest id.

Another user's personal accounts are never looked at, so no flag or kind reveals them; the same row on the family account can be a transfer for one member and not for the other.

`transferKind`, from the other side (the IBAN match, else the matched row's account): `saved` when this row is money leaving a non-savings account (amount below 0) for a `savings` account; else `shared` when it is money leaving a personal account (one member) for a shared account (more than one member): "Naar gedeelde rekening" in Persoonlijk; else `internal` (incoming sides, savings back to current, shared to personal, and an override `true` without an other side).

### `PUT /api/transactions/{id}/transfer` (0.6-3)
Body `{"transfer": true | false | null}`: `true` / `false` store the viewer's override ("Is een overschrijving" / "Is geen overschrijving"), `null` removes it. Answers `200` with the transaction as in `GET /api/transactions`. Any member who can see the transaction may set it, read-only members too: it is the viewer's own data and nothing shared changes; another user's override is never touched. A transaction the viewer cannot see answers the same `404` as a missing one; a body without `transfer`, with another type or with other fields answers `400`. It changes the `uncategorised` filter and count like the computed flag.

### `GET /api/accounts/{id}/transfers` (0.6-3)
The recognised transfers into an account ("Overschrijvingen naar deze rekening" on a manual account with an IBAN): the rows on the viewer's **other** accounts whose counterparty IBAN is this account's registered IBAN, newest first (booking date, then id), at most 50.
```json
[{"id": 41, "bookingDate": "2026-11-05", "amount": -20000, "from": {"id": 1, "name": "Zichtrekening"}, "counterparty": "Spaarrekening"}]
```
`from` is the account the row is on, `counterparty` its counterparty name. An account without IBAN answers `[]`; an account the viewer cannot see answers `404` like a missing one. Overrides do not filter this list.

## Reports (phase 0.7-1)
One query for what came in, what was put aside and what went out per month, for the viewer, with the rules written once (`ledger/reports.go`) and reused by the Transactions drill-down (0.7-2). Another user's accounts never enter a sum (privacy rule 5).

### `GET /api/reports/months` (0.7-1)
Query (all optional):
- `scope` (`alles` | `persoonlijk` | `gedeeld`, default `alles`): which current accounts are summed, as in `GET /api/transactions`. Anything else answers `400 invalid` "Kies alles, persoonlijk of gedeeld.". With `account` the scope does not narrow the selection.
- `account` (id): that one account instead of every current account of the scope. It must be a `current` account the viewer holds.
- `from`, `to` (months `YYYY-MM`, both inclusive): `from` defaults to `firstMonth`, `to` to the current month (Brussels, from the server clock).
- `detail` (`1`, 0.8.1-1): every month, and every account of the per-account list, also carries `detail`, the amounts split by the row's own category (below). Any other value leaves it out, and the answer is then the one without the parameter, byte for byte.

**The selection S** is the `account`, or else every account of the scope the viewer holds with `type = 'current'`. Savings and investment accounts are never in S, so their own rows (interest) never count. **Rows** are the viewer's `booked` rows on accounts in S whose booking date lies in the month; pending rows never count, and a split row counts by its parts, not by its own category.

**Buckets**, in this order, for a row (or a split part):
1. A transfer (the viewer's flag, override included, see "Transfers") whose other side is in S and whose history has started (its first booked row is on or before this row's date plus 3 days, the pairing window): **left out** (money moving inside S is neither income nor expense).
2. A transfer to a `savings` or `investment` account: **saved**, `-amount` (net: a withdrawal lowers it, a month can be negative).
3. (0.8-0a) A row or split part whose **top category counts as saved** (`saving` in `GET /api/categories`): **saved**, `-amount` (net: a withdrawal or interest in that category subtracts). It beats rules 4–9: a transfer to a shared or own account outside S, an override without partner or no transfer at all is saved; a split transfer's parts in a saving category are saved, its other parts follow rules 4–9 with their part amounts.
4. A transfer that has no other side at all (an override "is een overschrijving" without partner): **left out**.
5. A transfer out (`amount < 0`): an expense under the key `toShared` ("Naar gedeelde rekening", from a personal account to a shared one) or `toOwn` ("Naar eigen rekening", any other).
6. A transfer in (`amount > 0`): **income**.
7. A category of type `income`: **income** (net, a correction lowers it).
8. A category of type `expense`: an expense under the key of its **top category** (its parent's id, else its own), `-amount` (a refund lowers it; the key can end below 0).
9. No category: `amount < 0` is an expense under the key `none` ("Niet gecategoriseerd"), `amount > 0` is income.

The per-account list uses the same rules with S = {that account}, so every transfer of it is a flow: the per-account lists add up to more than the total by the transfers inside S.

```json
{
  "accounts": [1, 4],
  "firstMonth": "2025-11",
  "firstDate": "2025-11-01",
  "months": [
    {
      "month": "2026-10",
      "income": 335000,
      "saved": 20000,
      "expenses": { "1": 115000, "2": 25236, "3": 2795, "4": 14060, "5": 6896, "6": 6562 },
      "accounts": [
        { "id": 1, "income": 290000, "saved": 20000, "expenses": { "1": 100500, "3": 2795, "4": 14060, "5": 2598, "toShared": 45000 } },
        { "id": 4, "income": 90000, "saved": 0, "expenses": { "1": 14500, "2": 25236, "5": 4298, "6": 6562 } }
      ]
    }
  ]
}
```
Money in cents. `accounts` (top level) is S, in the order of `GET /api/accounts`. `firstDate` is the first booked date of a row with an amount (not 0) in S (a partial first month is drawn from it) and `firstMonth` its month. Every month from `from` to `to` is present, zeros included (`"expenses": {}`); an expense key appears only when its sum is not 0 and is a top category id (names, colours and icons come from `GET /api/categories`) or one of the fixed `none`, `toShared`, `toOwn`. The per-month `accounts` list (`id`, `income`, `saved`, `expenses` of each account of S) is present only when S holds more than one account. When S has no booked rows `firstMonth` and `firstDate` are `null`, and without `from` the answer has `months: []` (so it has when `to` lies before `firstMonth` and `from` is left out: `200`, not an error); when S is empty (no current account in the scope) the answer is `{"accounts": [], "firstMonth": null, "firstDate": null, "months": []}`, also with `from`.

**`detail` (0.8.1-1, only with `detail=1`).** Per month and per account, next to `income`, `saved` and `expenses`, summed from the same rows:
```json
"detail": {
  "income":   { "7": 285000, "transfer": 45000, "none": 5000 },
  "saved":    { "12": 18000, "13": 3000, "account-2": 20000 },
  "expenses": { "2": { "2": 20000, "21": 9521 } }
}
```
`income` and `saved` are keyed by the row's **own** category id: a subcategory's id when the row sits on a subcategory, the top's id for what is booked on the top itself (its own part); the app rolls subcategories up to their top with `GET /api/categories`. `income` also has `transfer` (money in from an own or shared account outside the selection) and `none` (uncategorised income); `saved` also has `account-<id>` (a transfer to that savings or investment account, bucket 2: only an account the viewer holds). `expenses` is `{top key: {own category id: amount}}` for top category keys only (`none`, `toShared` and `toOwn` carry no detail), and `expenses[k][k]` is the top's own part. Entries of 0 are left out. Identities: Σ `detail.income` = `income`, Σ `detail.saved` = `saved` (both net, so an entry can be negative) and Σ `detail.expenses[k]` = `expenses[k]`; a top whose expense nets to 0 is not in `expenses`, though `detail.expenses` can still hold its non-zero parts (they sum to 0). Each entry has a drill-down value for `GET /api/transactions?category=` ("Transactions").

**Errors**, all `400 invalid` unless noted, checked in this order: a month that is not `YYYY-MM` "Kies een maand als JJJJ-MM." (the message of the contributions route); `to` after the current month "De eindmaand ligt na deze maand."; `from` after `to` (also the default `to`) "De beginmaand ligt na de eindmaand."; an unknown `scope` (see above); then the account: an account of `type` savings or investment that the viewer holds "Kies een betaalrekening."; an account the viewer cannot see, an unknown one and a malformed `account` (not a positive whole number) answer the same `404 not_found` "Rekening niet gevonden.", so nothing tells whether another user holds it, and the access check comes before the type check. Last, a range of more than 600 months (50 years) answers `400` "Kies een periode van hooguit 50 jaar.", because every month in range is present in the answer.

### `GET /api/reports/budgets` (0.8.1-2)
What each category's amount on Overzicht is read against, per account and month. Query and errors are those of `GET /api/reports/months` (`scope`, `account`, `from`, `to`; a savings account `400` "Kies een betaalrekening.", a hidden or unknown one `404`, `to` not after the running month; the report decides, so the words and the order are the same, and so are the accounts and the months of the answer: `from` defaults to the selection's first month). `detail` is ignored.
```json
{"months": [{"month": "2026-11", "accounts": [
  {"id": 1, "categories": [{"categoryId": 3, "reference": 35000, "source": "budget"},
                           {"categoryId": 1, "reference": 100500, "source": "average"}]},
  {"id": 4, "categories": []}]}]}
```
Every month lists every account of the selection (in the report's order), each with its `categories` (top expense categories that are not saving, by id, `[]` when none). The **reference** of a category in a month is
- its `budget`: the account's budget row with the greatest `fromMonth` up to that month, the row Planning uses (`amount: null` or no row: no budget; a budget of 0 is a reference of 0), else
- its `average`: a full-amount average from the report's own rule, not the forecast's: the account's own report (the account alone, for the same viewer; rows and split parts, refunds net) of that category over the account's **history months**, summed, divided by their number and rounded half away from zero, left out when it is 0; one spike month is capped first (0.9.2-3, "The spike rule" of "Forecast"), and then the entry carries `"capped": 1` (left out when nothing is capped, so an answer without a spike is byte for byte what it was). History months are the forecast's (at most the 6 complete months before the running month, from the account's first booked month when its first booked row is on the 1st, else the month after, only months with a booked row). Unlike the forecast's `average` (variable spending only: rows matched to a confirmed recurring item left out), it counts recurring items such as the rent, because Overzicht's amount does; the two are the same for a category without one.

The average is defined relative to today: it is the same for every month of the answer (before the first booked month of an account there is no category). A budget applies from its month on, so a past month shows the average until a budget row starts. A category appears when it has a budget that applies or an average above 0. Budget rows and history months are account-level (the same for every member of a shared account); only the average follows the viewer's own report (they differ only when a member marked a categorised row of it an own transfer). Planning's figures (`GET /api/planning`) do not change.

**`average=1`** (0.9.1-4, opt-in; any other value is ignored): every entry of `categories` also carries `"average"`, the full-amount 6-month average described above in cents, `0` when the category has no history (never left out), also when `source` is `budget`: `{"categoryId": 3, "reference": 35000, "source": "budget", "average": 4028}`; with it `capped` describes `average` whatever `source` is, without it `capped` is only on a `source: "average"` entry. The categories listed are the same as without the flag, and without it the answer is byte for byte what it was. Budgetten reads it for its second warning (the total is below the average); it follows the viewer's own report like the average itself, and the hidden-account `404` is the same.

### `GET /api/reports/balances` (0.8.1-5)
What Overzicht's "Saldo" chart draws: per account its end-of-day balance over the selected months, and its buffer. Query and errors are those of `GET /api/reports/months` (`scope`, `account`, `from`, `to`; a savings account `400` "Kies een betaalrekening.", a hidden or unknown one `404`, `to` not after the running month; the report decides, so the words, the order, the accounts (in the report's order) and the months are the same: `from` defaults to the selection's first month). `detail` is ignored.
```json
{"accounts": [
  {"id": 1, "buffer": 90000, "firstDate": "2025-11-01", "missing": false,
   "points": [{"date": "2026-10-31", "balance": 102355}, {"date": "2026-11-01", "balance": -43145},
              {"date": "2026-11-02", "balance": 241855}]},
  {"id": 6, "buffer": 0, "firstDate": null, "missing": true, "points": []}]}
```
Money in cents. One entry per account of the selection, never a sum over accounts; an empty selection answers `{"accounts": []}`. `buffer` is the account's buffer today (buffer changes are not historised). `firstDate` is the account's first booked date (`null` without a booked row, and also while `missing`). `points` are **step points**: the balance of a date holds until the next point, and the last one holds through today (or to the end of the last selected month). The first point is the end of the day before the first selected month (1 November: 31 October), or the end of the account's first booked day when that is later (no line before the first booked row); then one point per day with booked rows, up to today and no later than the last selected month's last day (the answer has no future: that is Planning).

The balance is **reconstructed backwards** from the account's newest balance snapshot, the forecast's rules 1 and 2 (`planning/history.go`, the code `GET /api/planning` runs for the running month's past days): the balance now is the snapshot plus the booked rows dated after the snapshot's date, and the end of day d is that balance minus the booked rows dated after d (pending rows never count). So the line of the running month is the forecast's own past `days`, and the point before it is the month's `start`. A missing booked row shifts every earlier day (the line drifts); the buffer drawn for a past day is today's. An account without any balance snapshot answers `"missing": true` and `"points": []` (as `GET /api/planning` lists it under `missing`), with its `buffer`. The history is account-level (snapshot, booked rows and buffer are the same for every member of a shared account: Bert and Partner get the same bytes for it); only the selection follows the viewer, so another user's account never appears.

### `GET /api/reports/receipt` (0.9-3c)
The receipt of one week, month, quarter, year or custom range of months (Overzicht's Maand, Kwartaal, Jaar and Eigen, and the week of the notifications): what came in, went out per category and subcategory, went to savings, the result and the comparison with the previous period, built once in Go (`receipt.Build`, package `server/internal/receipt`) so the week and month e-mail (0.9-3e) and the receipt page (0.9-3d) show the same numbers. It sums the report rule of `GET /api/reports/months` over the period (`ledger.ReportRange`, with `detail`); nothing is recomputed.

Query: `periode` `week`, `maand`, `kwartaal`, `jaar` or `eigen` (required); `van` a date `YYYY-MM-DD` **inside** the period (required; the server normalises it to the period, so the 1st, the 15th and the 31st give the same bytes); `tot` a date `YYYY-MM-DD`, required for `eigen` and ignored for the other kinds; `scope` `alles` (default), `persoonlijk` or `gedeeld`; `account` an account id (a current account the viewer holds; it wins over `scope`, and the answer echoes the `scope` asked, `alles` by default). A **week** is the ISO week, Monday to Sunday (Brussels dates; 29 Dec 2025 is in week 1 of 2026), a **month** the calendar month, a **quarter** the calendar quarter (Jan–Mar, Apr–Jun, Jul–Sep, Oct–Dec) holding `van`, a **year** the calendar year holding `van`, and **eigen** the whole months from `van`'s month to `tot`'s (the 1st of the one to the last day of the other, at most 600 months, as `GET /api/reports/months`). The answer's `period` echoes the kind; `from` and `to` are the normalised dates.

```json
{"period": "maand", "from": "2026-10-01", "to": "2026-10-31", "label": "Oktober 2026",
 "scope": "alles", "scopeLabel": "Alle rekeningen samen · ter info",
 "running": false, "partialFrom": null, "stand": "2026-11-18T20:00:00+01:00",
 "income":   {"total": 335000, "prev": 330000, "trend": {"pct": 2, "kind": "flat"},
              "rows": [{"key": "7", "name": "Salaris", "emoji": "💼", "amount": 285000}, ...]},
 "expenses": {"total": 170549, "prev": 176133, "trend": {"pct": -3, "kind": "flat"}, "groups": [
   {"key": "2", "name": "Boodschappen", "emoji": "🛒", "amount": 25236, "prev": 27106,
    "trend": {"pct": -7, "kind": "down"}, "budget": {"amount": 26821, "kind": "average", "pct": 94},
    "children": [{"key": "21", "name": "Supermarkt", "amount": 20000}, {"key": "2", "name": "Boodschappen zelf", "amount": 5236}]},
   {"key": "none", "name": "Niet gecategoriseerd", "amount": 840, "prev": 3285, "trend": {"pct": -74, "kind": "down"}}, ...]},
 "saved":    {"total": 20000, "prev": 20000, "trend": {"pct": 0, "kind": "flat"},
              "rows": [{"key": "account-2", "name": "Naar Spaarrekening", "amount": 20000}]},
 "result":   {"total": 144451, "prev": 133867},
 "notes": [], "empty": false}
```
(The excerpt is shortened and its `children` are illustrative: the demo's October has none. The full answer on the demo is `fixtures/receipt/model-month-2026-10.json`, pinned by `TestReceiptFixtures`.)

- Money in cents, as everywhere. The model carries numbers and words only: no colour and no verdict. `account` (the id) is present only when one account was asked for. Every list is `[]`, never `null`; `partialFrom`, `prev`, `trend`, `budget` and `emoji` are absent or `null` as shown below.
- `label` is "Week 47 · 16–22 nov 2026" (the ISO week-year around New Year, "26 okt – 1 nov 2026" across a month end), "Oktober 2026", "3e kwartaal 2026 · jul–sep", "Jaar 2026" ("Jaar 2025 · vanaf 1 nov" for a year the history only partly covers; the other kinds say that with `partialFrom` and the note), or for `eigen` "Mei – oktober 2026", "Nov 2025 – okt 2026" across years and "Oktober 2026" for one month. `scopeLabel` names the account, or the scope's accounts with "samen · ter info" when several are summed: a sum of accounts is shown as information, never read against a budget.
- `running` is true while the period's last day is today (Brussels) or later: the current week, month, quarter, year or range is valid, and the bank delivers today's rows only tomorrow, so the snapshot reads low (the `notes` say so). `stand` is the server's time of the answer (RFC 3339, Brussels). **Pending rows stay out**, as in every report.
- **Sections and rows.** `income`, `expenses` and `saved` hold a `total` and their rows (`rows`; for expenses `groups`). A row is a top category (`key` its id, `name`, `emoji`), largest amount first, rows of 0 left out; the pseudo rows: income `transfer` "Overschrijvingen" and `none` "Niet gecategoriseerd", expenses `none` "Niet gecategoriseerd", `toShared` "Naar gedeelde rekening" and `toOwn` "Naar eigen rekening", saved `account-<id>` "Naar <rekening>". `children` are the own-category amounts of the top's subcategories (largest first, `key` the category id) and are present only when two or more entries are in the row; the part booked on the top itself is the row "<top> zelf" (the wording of Overzicht's breakdown). A category the tree no longer knows is "Categorie <id>".
- **Comparison.** `prev` and `trend` come from the previous period of the same kind (last week, last month, the previous quarter, the previous calendar year; for `eigen` the range of as many whole months just before it) **even while the period is running**. They are absent when there is no comparison: the previous period starts before the account's history, or the current period is a partial first one (`partialFrom` is then the date the history starts, "Je geschiedenis begint op 19 nov." is in `notes`). `trend.kind` is `up` (rounded percent above +5), `down` (below −5), `flat`, or `new` (the previous amount was 0 or below, `pct` absent); no trend on a row of 0 or less. `pct` is JavaScript's `Math.round`, the number Overzicht shows.
- **Budgets, months only.** An expense group of a month carries `budget`: `amount` the sum of the references of the selection's accounts for that category (`GET /api/reports/budgets`: the budget row, else the full-amount average of the history), `kind` `budget`, `average` or `mixed` (accounts that disagree), `pct` the group's amount as a percent of it (absent when the reference is 0, never negative). A week, a quarter, a year and a custom range have no `budget`; a category with no reference has none. In `alles` it is the sum of each account's plan, shown as text, never judged.
- `result` is `income − expenses − saved`, and the previous period's in `prev`.
- `notes` are lines for under the receipt: "Loopt nog, tot zo 22 nov: de bank geeft de transacties van vandaag pas morgen door." while running; "Niet volledig: <rekening> is niet bijgewerkt sinds <datum>." (or "…is nog niet bijgewerkt.") for each bank account of the selection whose sync fails or is stale and whose last sync was not after the period (manual accounts never); "Je geschiedenis begint op <datum>." for a partial first period.
- `empty` is true when nothing of income, expenses or saved is in the period (the trigger of 0.9-3e then sends nothing). A period before the history is such an answer: `200`, not an error.

Errors, all JSON like the others and checked before anything is read: unknown or missing `periode` `400 invalid` "Kies week, maand, kwartaal, jaar of eigen."; a missing or malformed `van` (also `2026-1-5`, `2026-02-30`) `400 invalid` "Kies een datum als JJJJ-MM-DD."; for `eigen` a missing or empty `tot` `400 invalid` "Kies een einddatum.", a malformed one the date message above, a `tot` before `van` `400 invalid` "De einddatum ligt voor de begindatum.", more than 600 months `400 invalid` "Kies een periode van hooguit 50 jaar."; a period that has not begun (its first day is after today; the running quarter, year or range is fine) `400 invalid` "De periode ligt in de toekomst."; an unknown `scope` `400` "Kies alles, persoonlijk of gedeeld."; a savings account `400` "Kies een betaalrekening."; another user's account (current or savings), an unknown or a malformed `account` `404 not_found` "Rekening niet gevonden." (one answer for all of them). Without a session `401`.

**Privacy.** Only the viewer's own current accounts enter a sum (rule 1 and 5 below); the budget references are account-level, the same for every member of an account; the notes name only accounts the viewer holds. `TestReceiptIsPerViewer` shows that rows added to Partner's accounts change none of Bert's receipts byte for byte.

## Categorise a transaction (phase 0.4-3)

A category by hand, "apply to similar and create a rule", a note and a split, per transaction. Every route needs `permission: edit` on the transaction's account: a transaction the viewer cannot see (another user's, an unknown or a malformed id) answers `404 not_found` ("Transactie niet gevonden."), one of a read-only account `403 forbidden`. Each change is one database transaction and answers the transaction as in `GET /api/transactions`. Error messages never repeat a note, a counterparty or an amount, and none of them is logged.

**One write path each.** A category by hand goes through `categorise.SetManual` (category set, origin `manual`, `rule_id` NULL; it refuses a split row); every automatic change goes through `categorise.Assign`, which only changes a row without split parts that has no category or one of origin `rule` or `suggestion`, and repeats that guard in its SQL. So a manual category, an imported one (`import`) and a split are never changed by rules, "apply to similar", a sync, a CSV import or the pending-to-booked carry-over; only an explicit pick on that single row replaces them.

### `PATCH /api/transactions/{id}` (0.4-3)
Body `{"categoryId": 2}` and/or `{"note": "verjaardagscadeau"}`, at least one field (`400` otherwise).
- `categoryId`: an existing category (`400` "Die categorie bestaat niet."; `null` answers `400`: a category is changed, not removed). Pending rows may be categorised. The row becomes origin `manual` without a rule; a category set by a rule, a suggestion or an import that is picked again by hand becomes `manual` too, and the same manual category again changes nothing. A split row answers `400` ("Deze transactie is gesplitst. Pas de splitsing aan of maak ze ongedaan.").
- `note`: trimmed, runs of white space (line breaks too) collapsed into one space, no control characters, at most 200 characters (`400` "De notitie heeft hoogstens 200 tekens."); `""` or `null` clears it. A note is plain data, visible to every member of the account and not searched.

### `GET /api/transactions/{id}/similar` (0.4-3)
The preview of "Toepassen op vergelijkbare en regel maken" for the row's **current** category; it writes nothing.
```json
{ "counterparty": "Colruyt Laagste Prijzen", "scope": "user", "count": 14,
  "skipped": { "manual": 2, "import": 0, "split": 0, "rule": 1 } }
```
- `counterparty`: the rule's text, the row's counterparty name cleaned as rule input (control characters dropped, white space collapsed, at most 140 characters). `""` when the row has no counterparty name: there is no basis, `count` and every `skipped` are 0 (the web app hides the checkbox).
- `scope`: `user` when the row's account has exactly one member: the rule is a user rule of the viewer and covers every account where the viewer is the only member and has edit. `account` otherwise: an account rule of the row's account, covering that account only.
- `count`: the stored rows **other than this one** (pending rows too) whose category the rule would change. `skipped`: the other rows that match the rule but stay as they are: `manual` (a manual category), `import` (an imported category, or one of unknown origin), `split` (split parts), `rule` (open to rules, but another rule outranks this one). A row that already has the category counts in none of them.
- `400` "Kies eerst een categorie." for a row without a category; `400` for a split row. Needs edit permission like the `POST` (a read-only member gets `403`).

### `POST /api/transactions/{id}/similar` (0.4-3)
No body (`{}` is allowed). In one database transaction: the checks of the preview (no counterparty name: `400` "Deze transactie heeft geen tegenpartij om op te vergelijken."), the row's current category made manual (`SetManual`), the rule created or reused, and that rule applied with the same engine as the preview (`categorise.Plan`, written through `categorise.Assign`). Answers `200`:
```json
{ "transaction": { "id": 101, "categoryOrigin": "manual" },
  "rule": { "id": 9, "accountId": null, "priority": 0, "counterparty": "Colruyt Laagste Prijzen", "counterpartyExact": false,
            "counterpartyIban": null, "communication": null, "communicationRegex": false,
            "amountMin": null, "amountMax": null, "categoryId": 2, "permission": "edit" },
  "ruleCreated": true, "updated": 14,
  "skipped": { "manual": 2, "import": 0, "split": 0, "rule": 1 } }
```
(`transaction` in full as in `GET /api/transactions`, shortened here.)
- The rule: `counterparty` as in the preview, "contains", no other condition, priority 0, the row's category; owner per `scope` (a user rule of the viewer, or an account rule of the row's account).
- **Reuse.** When the owner already has a rule whose only condition is this counterparty ("contains", equal after normalising: case, diacritics and white space do not matter), that rule gets the row's category and `ruleCreated` is `false`; no second rule is made. This is the repair after a wrong pick and the undo of a bulk apply: pick the right category with the checkbox on again, the same rule is reused and the rows it set follow. There is no history of rows to restore.
- `updated`: the rows other than the clicked one whose category changed; it equals the preview's `count`, and `skipped` the preview's `skipped`. Idempotent: a second call answers `updated: 0` and `ruleCreated: false`.
- The 201st rule of an owner answers `400` and changes nothing (reuse is not capped).

### `PUT /api/transactions/{id}/split` (0.4-3)
Body `{"parts": [{"categoryId": 3, "amount": -6492}, {"categoryId": 1, "amount": -2150}]}`. Booked rows only (a pending row's amount may still change: `400` "Splitsen kan pas als de bank de transactie boekt."); 2 to 10 parts; every part has the sign of the transaction's amount and is not 0; the parts add up to the amount exactly (`400` "De delen tellen samen niet op tot het bedrag."); every category exists. It replaces earlier parts. The row's own category, origin and rule stay stored but hidden, to come back on undo. Answers the transaction (`category` `null`, `splits` set).

### `DELETE /api/transactions/{id}/split` (0.4-3)
Removes the parts and answers the transaction with its earlier category back (or none). A row without parts answers `200` too.

**A split row** is never changed by a rule or a suggestion, cannot get a category by hand (`PATCH` answers `400`), is not "uncategorised", and counts under its parts' categories in `GET /api/categories`. A category a split part uses cannot be removed with `moveTo=none` (see "Categories").

### Pending to booked (0.4-3)
When a sync deletes a pending row that the bank books now (see "Sync with a real connection"), a booked row of the same fetch that is being **stored now** (never one that was stored before) inherits from it: its note, and its category with origin `manual` when the pending row's category was manual. Nothing else is carried: a rule's category comes back through the rules on the new row, there is no rule link and no split (pending rows cannot be split). Pairs: same account, same signed amount, the same counterparty after normalising (case, diacritics and white space do not matter), booking dates at most 7 days apart; one to one, the closest dates first (then the lower pending id, then the earlier booked row). The same fetch again changes nothing.

### Decisions (0.4-3)
- Splits only on booked rows; the row's own category is kept under a split for undo.
- Notes: at most 200 characters, visible to all members of the account, changed with edit permission, not searched.
- An imported category is protected from automatic writers and from "apply to similar"; only a pick by hand on that single row replaces it.
- "Apply to similar" changes only rows without a category or with a rule's or a suggestion's; never a manual or imported category or a split.
- Transfers between own accounts may carry a category: nothing skips them.

## Suggestions (phase 0.4-4)

A suggestion (CAT-5) proposes, for a counterparty the viewer has categorised before, the category they chose most often, for the rows of that counterparty that still wait for a category. It is computed on every read from the viewer's own data; nothing of another user is used and `GET` writes nothing. Learning on the Bilance history (confidence, level, backfill) is 0.5-6, below.

**Model** (`categorise.Suggest`):
- Training rows: the transactions on accounts the viewer holds (read-only too) without split parts, with a category of origin `manual` or `import` (human decisions; categories set by a rule or a suggestion are echoes and do not count) and a counterparty name. They are grouped per counterparty key: the name normalised like rule text (lower case, diacritics folded, white space collapsed), so `Bakkerij De Graankorrel` and `BAKKERIJ  DE GRAANKORREL` are one key.
- Per key: `seen` = its training rows; the category with most rows wins (a tie: the category of the newest row, by booking date then id); `confidence` (0.5-6, smoothed) = round(100 × the winner's rows / (`seen` + `categorise.Smoothing`)) with `Smoothing` 2. A share earned on few rows counts for less: 2 of 2 is 50, 3 of 3 is 60, 8 of 8 is 80, 10 of 10 is 83, 8 of 10 is 67, a 1:1 split is 25 (not offered).
- `level` (0.5-6): `high` when `confidence` ≥ 80 (`categorise.HighConfidence`) and `seen` ≥ 5 (`categorise.HighSeen`), else `low`. `high` is offered as a rule (the web app's "Maak regel" is its primary action); `low` is only for confirmation. At Smoothing 2 a confidence of 80 already needs 8 rows, so `HighSeen` only guards a later change of the formula.
- The training data is computed on every read, with nothing stored: rows of origin `manual` or `import`, so an undone import batch (its rows are gone) stops training at once, and a category set by a rule or a suggestion never trains.
- Offered when `seen` ≥ 2 (`categorise.MinSeen`), `confidence` ≥ 40 (`categorise.MinConfidence`), `open` ≥ 1, the category exists, and the viewer has not confirmed or dismissed that key and category before. `open` = the rows of the key without a category and without split parts (pending rows and transfers too) on accounts the viewer may **edit**. Only the winning category is offered: a dismissed winner does not make way for the second.
- Every suggestion waits for confirmation; nothing is applied automatically.

### `GET /api/suggestions` (0.4-4)
```json
[ { "counterpartyKey": "bakkerij de graankorrel", "counterparty": "Bakkerij De Graankorrel",
    "categoryId": 2, "confidence": 92, "level": "high", "seen": 11, "open": 1 } ]
```
`counterparty` is the spelling of the newest open row. `level` is `high` or `low`. Order: `confidence` desc, `open` desc, `counterpartyKey`. "N suggesties om te bevestigen" in Meer is the length of this list.

### `POST /api/suggestions/confirm` (0.4-4)
Body `{"counterpartyKey": "bakkerij de graankorrel", "categoryId": 2}`. In one database transaction: the suggestion is derived again; every open row of the key on the accounts the viewer may edit gets the category through `categorise.Assign` with origin `suggestion` and no rule (a row with any category, and a split row, stays as it is, so a manual, imported or rule category is never replaced); the viewer gets a rule for new rows (below); the decision `confirmed` is stored. Answers `200 {"updated": 3, "rule": {"id": 12, "created": true, "conflict": false}}`. A suggestion that is not offered answers `404` "Deze suggestie bestaat niet meer."; one the viewer confirmed already answers `200 {"updated": 0, "rule": null}` (a repeated request: nothing changes). A confirmed suggestion never comes back for that key and category: it categorised the rows that waited then. Rows that arrive later get the category from that rule when they land on one of the viewer's personal accounts.

**The rule.** Confirming also makes sure the viewer has a user rule (no account, as "apply to similar" makes for a personal account) with the condition "counterparty is equal to" the suggestion's counterparty (the newest spelling, cleaned like rule text) and the suggestion's category, in the same transaction. The rule is not run: the confirm just categorised the rows that waited. `rule` says what happened:
- `created: true`: a new rule, `rule.id` is its id.
- `created: false, conflict: false`: an equivalent rule existed and is reused, nothing is written: the first, in evaluation order, of the viewer's user rules whose only condition is that counterparty (normalised), "is equal to" or "contains", with the suggestion's category.
- `conflict: true` (`created: false`): the viewer's rule for that counterparty has another category; `rule.id` is that rule and it stays as it is. No rule is created and the rows that waited are still categorised.
- `rule: null`: there is no rule to report: a repeated confirm, or a counterparty name that rule text cannot hold (cleaning it, for example cutting it to the length rule text may have, changes its normalised form).
- A user rule only applies to accounts where the viewer is the only member (as in the preview above): a suggestion built from the rows of an account with more than one member categorises those rows, but its rule will not reach that account.
- The limit of 200 rules per owner applies: at the limit the creation fails with its usual `400` "Er zijn al 200 regels voor deze eigenaar. Verwijder er eerst een." and the whole confirm fails with nothing stored (no row categorised, no decision).

### `POST /api/suggestions/dismiss` (0.4-4)
Same body. Stores `dismissed` and answers `204`; the suggestion never comes back for that key and category. Not offered: `404` as for confirm; dismissed already: `204` again (a repeated request).

### `GET /api/suggestions/backfill` (0.5-6)
What "Geschiedenis toepassen" would do, written nowhere: the offered suggestions (the same `categorise.Suggest`, the same training, thresholds and decisions) as one list with a preview, for the rows without a category and without split parts on the accounts the viewer may edit.
```json
{ "groups": [ { "counterpartyKey": "bakkerij de graankorrel", "counterparty": "Bakkerij De Graankorrel",
    "category": { "id": 2, "name": "Boodschappen", "icon": "🛒", "colour": "c2" },
    "level": "high", "confidence": 92, "rows": 4,
    "examples": [ { "date": "2026-11-12", "amount": -450 } ] } ],
  "rows": 4, "left": 9, "limit": 2000, "groupLimit": 200 }
```
`groups` has the order of `GET /api/suggestions`. `examples` are at most 3 waiting rows, newest first, with date and signed cents only (no communication, IBAN, card text or raw row). `rows` is what the groups would categorise, `left` the waiting rows that stay without a category (no suggestion for their counterparty); `limit` and `groupLimit` are the most rows and groups one apply takes. Nothing of another user is used.

### `POST /api/suggestions/backfill` (0.5-6)
Body `{"items": [{"counterpartyKey": "bakkerij de graankorrel", "categoryId": 2}]}`: the groups the viewer ticked, 1 to 200 pairs (`400` "Kies minstens één en hoogstens 200 groepen." otherwise; an empty key, a key over 200 characters or a `categoryId` below 1 is `400` "De gegevens kloppen niet."). In one database transaction every pair is derived again from what the learning proposes now; a pair that is not offered (a wrong category, another user's counterparty, a decided or dismissed one, nothing waiting any more) is skipped and counted as `stale`; a pair named twice counts once. The rows of the other pairs get the category through `categorise.Confirm`, that is `categorise.Assign` with origin `suggestion`: a row with any category (manual, rule, import or suggestion) and a split row stay as they are. If the pairs would categorise more than 2000 rows the whole call answers `400` "Dat zijn te veel transacties in één keer. Kies minder groepen (hoogstens 2000 transacties)." with nothing written. Answers `200 {"categorised": 17, "groups": 3, "stale": 1}`.

The apply is always an explicit act over a previewed list, never automatic. It only categorises: it creates no rule and stores no decision in `category_suggestions` (a suggestion disappears by itself once no row of it waits), and no import batch, so an undo of an import does not undo it. Every row it touched has origin `suggestion` and can be changed by hand on its transaction. Unlike `POST /api/suggestions/confirm` it makes no rule: a rule for new rows stays a separate choice ("Maak regel" or Bevestigen on the suggestion).

**Stored** in `category_suggestions` with `user_id` = the viewer: one row per user, key and category, with the decision (`confirmed` | `dismissed`; `open` is never written: open suggestions are computed) and the confidence and `seen` at that moment. Migration 0006 merges duplicates (keeping the lowest id) and adds a unique index on (`user_id`, `counterparty_key`, `category_id`) for user rows. Merging a category moves the decisions along (on a clash the target's stays); deleting it (with or without a target, 0.9.2-7) deletes them. Errors never repeat a key or a counterparty, and none is logged.

## Planning (0.8)

### Planning data (0.8-1)
What the forecast is built on, per account: recurring items, budgets and planned one-off items. They belong to the **account**: every member reads them, members with Bewerken write them, a member with Lezen gets `403 forbidden`, and an account the viewer does not hold (or does not exist) answers `404 not_found` before anything else of the request is looked at ("Rekening niet gevonden." for a body's `accountId`, "Post niet gevonden." / "Geplande post niet gevonden." for an id in the path; a budget has no id route). Only `current` accounts carry planning data: a write for a savings or investment account answers `400` "Kies een betaalrekening.". Money is in cents, dates are `YYYY-MM-DD`, months `YYYY-MM`. A write answers or lists nothing of other accounts; the web app refetches after every write.

All three lists take `scope` (`alles` default, `persoonlijk`, `gedeeld`, as in `GET /api/transactions`; anything else `400` "Kies alles, persoonlijk of gedeeld."): the **current** accounts of that scope the viewer holds, in `GET /api/accounts` order. There is no `account` filter.

#### `GET /api/planning/items?scope=`
```json
{"items": [{"id": 3, "accountId": 1, "description": "Naar gedeelde rekening", "counterparty": "Naar gedeelde rekening", "amount": -45000,
            "amountRule": "fixed", "frequency": "monthly", "day": 1, "month": null, "endDate": null, "kind": "transfer", "state": "confirmed",
            "categoryId": null, "suggestedCategoryId": null}]}
```
Confirmed and ignored items, ordered by account, then `state` (`confirmed` before `ignored`), then `day`, then `id`. `amountRule` is `fixed` or `average`; `frequency` `monthly`, `quarterly` or `yearly`; `day` 1–31 (day 29–31 falls on the last day of a short month); `month` is `null` for monthly, else 1–12: the anchor month of a quarterly item (it falls in that month and every third month after) or the month of a yearly one; `endDate` is `null` or the last date an occurrence may have; `kind` is `income`, `expense`, `saving`, `transfer` or `contribution` (a member's payment into a shared account: income for the forecast, left out of the "other income" of the required contribution); `state` is `confirmed` or `ignored` (a suggestion is never stored: it is computed on read, 0.8-2). `counterparty` is the name the item matches by (as on the bank row, `""` for an item added by hand), `description` the label shown. The counterparty IBAN an item may also match by is stored, never in a request or an answer (it can be a member's personal IBAN).

**Category (0.9.1-3).** `categoryId` is the item's own category or `null` ("Zonder categorie"): an `expense` item takes an expense category that does not count as saved (a top category or a subcategory, which rolls up to its top), a `saving` item a saving category (information only: no budget and no effect on the forecast), every other kind and every `ignored` item none. `suggestedCategoryId` is **output only** and only on this list: for a confirmed `expense` or `saving` item, the category (a subcategory or a top one) that most of the item's matched, **booked** payments carry, found by the forecast's own match pass over the rows the forecast loads (the 6 complete months before the running month and the running month); only parts that fit the kind count (each part of a split row counts as one payment), and a tie goes to the category on the newest payment, then the lower id. It is `null` for every other item, for an item without a fitting payment in that window (a yearly item not paid in it, an item without a counterparty whose payment had another amount) and for an account without a balance snapshot. It is computed per account on every read, account-level and the same for every member (no counterparty IBAN, no per-viewer data), and says nothing about `categoryId`: the web app offers it as a one-tap choice, nothing is changed automatically. `POST` and `PATCH` answer the bare item with `categoryId` and no `suggestedCategoryId`; a request carrying `suggestedCategoryId` is `400` "De gegevens kloppen niet." like any unknown field.

#### `POST /api/planning/items`
Body: `accountId`, `description`, `amount`, `frequency`, `day`, `kind` are required; `counterparty` (default `""`), `amountRule` (default `fixed`), `month`, `endDate` and `state` (`confirmed` default, or `ignored`) are optional; `fromSuggestion: true` makes the server copy the counterparty IBAN of the account's **newest booked row** whose name has the same `planning.Key` and whose amount lies within ±10 % of the item's (so the same sign), skipping rows without an IBAN (a Bilance import); none when no such row has an IBAN or when such rows carry different IBANs. `categoryId` (default `null`) is optional. Answers `201` with the stored item. An item created by hand has no IBAN.

#### `PATCH /api/planning/items/{id}`
Any of the fields above except `accountId` and `fromSuggestion` (`400` "De gegevens kloppen niet." for those, and for unknown fields such as `suggestedCategoryId`); `month`, `endDate` and `categoryId` may be `null` (`categoryId: null` clears the category). The merged item is checked again as a whole and answered (`200`). Changing `counterparty` clears the stored IBAN. An unchanged `endDate` is not checked, so an item whose end date has passed can still be edited.

#### `DELETE /api/planning/items/{id}`
`204`. Deleting an ignored item brings its suggestion back ("Toch tonen").

**Item rules**, all `400 invalid` with the Dutch message, checked in this order after the access checks: unknown `kind` "Kies inkomst, uitgave, sparen, overschrijving of bijdrage."; unknown `frequency` "Kies maandelijks, per kwartaal of jaarlijks."; unknown `amountRule` "Kies een vast bedrag of het gemiddelde."; unknown `state` "Kies bevestigd of genegeerd."; `counterparty` over 140 characters "De tegenpartij heeft hoogstens 140 tekens." (texts are trimmed). An `ignored` item's `description` **is** its `counterparty` (what the request sends is replaced). Then `description` empty "Geef de post een naam." and over 80 characters "De naam heeft hoogstens 80 tekens." (confirmed items only); `amount` 0 "Vul een bedrag in.", over € 1.000.000 in either direction "Dit bedrag is te groot."; `contribution` on an account that is not shared "Een bijdrage hoort bij een gedeelde rekening." (shared: the flag or more than one member, 0.8-0b); `transfer` on a shared account "Kies inkomst of bijdrage voor een gedeelde rekening."; the sign (`income` and `contribution` positive, `expense` and `saving` negative, `transfer` either) "Een inkomst is positief, een uitgave negatief."; `day` outside 1–31 "Kies een dag van 1 tot 31."; `month` missing or outside 1–12 for quarterly and yearly "Kies de maand." (a monthly item stores none, whatever is sent); `endDate` not a date "Kies een datum als 2026-11-18.", before today "Kies een einddatum vanaf vandaag." (today in Brussels, from the server clock); then the category (0.9.1-3): `categoryId` of a category that does not exist "Die categorie bestaat niet."; with kind `income`, `transfer` or `contribution` "Alleen een uitgave of sparen krijgt een categorie."; with kind `expense` a category whose top is an income or a saving category "Kies een uitgavencategorie die niet als gespaard telt."; with kind `saving` a category whose top does not count as saved "Kies een spaarcategorie.". The merged item is checked as a whole, so a `PATCH` that changes `kind` or sets `state` to `ignored` **without naming `categoryId`** does not fail on its stored category: it clears the category when it no longer fits (an `ignored` item never keeps one, and a category sent with it is dropped); a `PATCH` that names a `categoryId` that does not fit is refused.

#### `GET /api/planning/budgets?scope=`
```json
{"budgets": [{"id": 1, "accountId": 1, "categoryId": 3, "fromMonth": "2026-11", "amount": 35000}],
 "extras": [{"accountId": 1, "categoryId": 3, "month": "2026-12", "amount": 20000}]}
```
By account, category and `fromMonth`. A row says: from `fromMonth` on, this category of this account has this budget; the row with the greatest `fromMonth` up to a month applies to it, `amount: null` means no budget (the forecast uses the average of past months), no row means the average too. Since 0.9.1 the amount is the **total** for the month, the costs of the recurring items assigned to the category included (see "Forecast").

#### `PUT /api/planning/budgets`
Body `{"accountId": 1, "categoryId": 3, "fromMonth": "2026-11", "amount": 35000}`; `amount` is cents (0 up to € 1.000.000) or `null` and must be present. One transaction: it upserts the row of `fromMonth` and deletes the account's and category's rows with a **later** `fromMonth` ("from this month on"); a `null` right after no row or a `null` row is simply not stored. Answers `200` `{"budgets": [...]}` with the rows of that account and category after the change (`[]` when none is left). The category must be a **top** category of type expense that is not a saving category: unknown "Die categorie bestaat niet.", income "Kies een uitgavencategorie.", a subcategory "Een budget hoort bij een hoofdcategorie.", saving "Voor een spaarcategorie stel je geen budget in."; `fromMonth` not `YYYY-MM` "Kies een maand als JJJJ-MM.", before the current month (Brussels) or after the current month + 24 "Kies een maand vanaf deze maand, tot 24 maanden vooruit."; `amount` below 0 "Een budget is niet negatief.", above the maximum "Dit bedrag is te groot."; a missing `amount` "De gegevens kloppen niet.". Turning a category income or saving, moving it under a saving parent, deleting it, or merging or moving it into a category whose top is not an expense category that is not saving deletes its budgets (0.8-0a); a merge, or a top moved under another top, adds them to the receiving top's (0.9.2-7, "Budgets on merge and move" in "Categories").

#### `PUT /api/planning/budget-extras` (1.1, BUDGET-1)
Body `{"accountId": 1, "categoryId": 3, "month": "2026-12", "amount": 20000}` adds EUR 200 to the normal December budget, not to every following month. It replaces the extra at this account/category/month key; `amount: 0` removes only that key. Ordinary budget rows, later base changes and other months' extras are untouched. Answers `200` `{"extras": [...]}` with the remaining extras of that account/category. GET budgets lists the viewer's extras by account, category and month, including past and archived/paused extras.

Requires an editable current account, an active top expense category that is not saving, and a month from the current Brussels month through +24. The same access, category and month errors as ordinary budgets apply. Amount is required integer cents: missing or null is `400 invalid` "Vul een extra bedrag in.", negative "Een extra budget is niet negatief.", above EUR 1,000,000 "Dit bedrag is te groot.". A fixed base plus extra above that bound is refused ("Het budget met het extra bedrag is te groot."); changing a permanent base also checks its retained future extras before changing any rows. Average-based categories retain their dynamic average: the stored extra is bounded, the changing average is not frozen or capped by this limit.

Migration `0025_budget_extras.sql` stores positive amounts with account/category delete cascades. Archive pauses calculations but preserves records; restore resumes them. Eligible category merges and top-to-sub moves add extras at equal account/month keys into the receiving top, independently of whether the ordinary budget uses an average. An archived or ineligible source's extras are discarded. Deletion and conversion to income/saving clear the affected extras. Whole-database backups include this table.

Forecast entries and report references carry `monthExtra` when nonzero. For a fixed base, `total = base + monthExtra`, then `plan = max(0, total - recurring)`; on an average, `total` stays 0 and `plan = variableAverage + monthExtra`. Reports add it to their existing full-amount reference average instead; the `average` field itself never changes. Current-month spending and the last-day rule still apply. Later budgets do not inherit the extra, but later cash balances carry the chosen month's spending.

#### `GET /api/planning/planned?scope=`
```json
{"planned": [{"id": 1, "accountId": 1, "date": "2026-12-20", "month": "2026-12", "wholeMonth": false, "amount": -35000, "description": "Kerstcadeaus"},
             {"id": 3, "accountId": 1, "date": null, "month": "2027-07", "wholeMonth": true, "amount": -150000, "description": "Zomervakantie"}]}
```
Planned items dated from the first day of the current month on (an earlier one is not listed), by date then id. An item **without a day** (0.8.1-9, "ergens in de maand") answers `date: null`, `wholeMonth: true` and its `month`; it is stored as the month's 1st with `whole_month = 1` (migration 0021), so it is listed from the running month on and sorts with the 1st of its month. A dated item has `wholeMonth: false` and `month` = the month of its `date`; `month` is always set.

#### `POST /api/planning/planned`, `PATCH /api/planning/planned/{id}`, `DELETE /api/planning/planned/{id}`
Body `accountId`, `amount`, `description` and **either** `date` (`YYYY-MM-DD`) **or** `month` (`YYYY-MM`: an item without a day, 0.8.1-9), never both (`400` "Kies een dag of alleen een maand."); a `PATCH` any of `amount`, `description` and `date` or `month`, and it may switch between the two (`{"month": "2026-12"}` makes a dated item dayless, `{"date": "2026-12-25"}` gives a dayless one a day; a `null` counts as not sent). `201` with the item, `200` with the item, `204`; the item is `{id, accountId, date, month, wholeMonth, amount, description}` as listed above. `wholeMonth` is output only: a request that sends it is `400` "De gegevens kloppen niet.". The creator is stored (`created_by`) but not shown; any member with Bewerken may change or delete it. `description` empty or `amount` 0 "Vul een omschrijving en een bedrag in."; `description` over 80 characters "De omschrijving heeft hoogstens 80 tekens."; `amount` over the maximum "Dit bedrag is te groot."; `date` not a date "Kies een datum als 2026-11-18.", empty or before today "Kies een datum vanaf vandaag.", after the last day of the current month + 24 "Kies een datum binnen 24 maanden."; `month` not a month "Kies een maand als JJJJ-MM.", before the current month "Kies een maand vanaf deze maand.", after the current month + 24 "Kies een maand binnen 24 maanden." (neither `date` nor `month` is the empty date above). On a `PATCH` the date or month is checked only when it changes, or when the item switches between a day and a month, so a passed item stays editable until it is removed.

**An item without a day in the forecast** (0.8.1-9, `planning/forecast_project.go` rule 6b; items with a day are unchanged): it counts in its `month` from the running month on and is spread over the days of that month like variable spending. Later months: every day 1 … n. The running month: the days **after today** (today excluded); on the month's last day no day is left, so the whole amount goes on tomorrow, the 1st of the next month. Per day `v` = amount ÷ days (integer division, truncating toward zero, signed) and the last day takes the rest (`amount − v × (days − 1)`), so the days add up to the amount exactly: −€ 1.500,00 over the 31 days of July is −€ 48,38 a day and −€ 48,60 on the 31st. Every such day carries one `planned` item in `days` (`{"kind": "planned", "label": <description>, "amount": <the day's part>, "id": <the planned item's id>}`, after the daily estimate); the day balances, `low` and the month's `out` / `income` include the parts, the month's `planned` line holds the **whole** amount with the description listed once. It is **never matched** to a transaction, never `late` and never "Verwacht, niet gezien". Known limit: an item without a day that is paid during its month counts twice until the month ends (the booked row and the remaining spread days), so remove the item once it is paid. The web app recognises such a day item by its `id` matching a listed item with `wholeMonth: true`: no dot in the Kalender grid, "<description> (verdeeld)" on the day card and a line "<description> −€ 1.500,00 · verdeeld over juli (ongeveer −€ 48,38 per dag)" above the grid.

### Suggestions and the detection report (0.8-2)
Recurring items suggested from an account's history, computed on read and never stored (`planning/detect.go`, plan 0.8-2). Input: the account's **booked** rows dated today or earlier with an amount ≠ 0. Rows are grouped by `planning.Key` of the counterparty name, the sign and the counterparty IBAN (rows without an IBAN, such as a Bilance import, join the IBAN group of their key and sign when there is exactly one, so a mixed history is one run; else they form their own group per key and sign; an empty key is skipped). Per frequency (**monthly**: gaps 25–35 days, at least 3 rows, last row at most 45 days ago; **quarterly**: 80–100 days, 3 rows, 100 days; **yearly**: 350–380 days, 2 rows, 400 days) the candidate is the latest run of rows whose gaps lie in the range; a row closer than the minimum to the previous kept row is an **extra** (skipped), a gap above the maximum ends the run. The candidate is refused when its last kept row is too old (`stale`), it holds more extras than a quarter of its kept rows, rounded down (`extras`), or fewer than 75 % of its kept rows lie within ±10 % of their median (`amount`). The first frequency whose candidate passes wins. A group hidden by an item of the account (confirmed: `covered`; ignored: `ignored`) is not suggested: the same key and sign and, when the item stores a counterparty IBAN, the same IBAN; an item without one hides a group only when the group's amount lies within ±10 % of the item's (one name with a € 450 contribution and a € 200 savings order is two groups, each hidden by its own item).

#### `GET /api/planning/suggestions?scope=`
```json
{"suggestions": [{"accountId": 1, "counterparty": "Decathlon", "description": "Decathlon", "amount": -4290, "amountRule": "fixed",
                  "frequency": "quarterly", "day": 27, "month": 9, "kind": "expense", "seen": 4}]}
```
`scope` as for the lists above (the current accounts of that scope the viewer holds). Ordered by account, then `seen` (most first), then key. `counterparty` and `description` are the raw name of the run's newest row; `amount` is the median of the run's kept rows (an even count: the mean of the middle two, rounded half away from zero), `amountRule` `fixed` when every kept row has that amount, else `average`; `day` is the median day of month (an even count: the lower middle); `month` is `null` for monthly, else the month of the run's last kept row; `seen` the number of kept rows. `kind`: `saving` for an outgoing run whose newest row has a saving top category; on a **personal** account `saving` (outgoing) or `transfer` (incoming) when the counterparty IBAN is a savings or investment account the viewer holds, `transfer` when it is another current account the viewer holds; on a **shared** account `contribution` for an incoming run from a claimed contribution sender (0.6-5) and never a kind read from a member's own accounts, so its suggestions are the same for every member; otherwise `income` or `expense`. A suggestion never carries the counterparty IBAN. Confirm with `POST /api/planning/items` and `fromSuggestion: true`; ignore with `state: "ignored"`.

#### `GET /api/planning/detection?account=`
Read-only, for checking the heuristic on real data (no screen). `account` must be a current account the viewer holds (Lezen may read): another user's account of any type, an unknown or a malformed id answer `404` "Rekening niet gevonden."; the viewer's own savings or investment account `400` "Kies een betaalrekening.".
```json
{"accountId": 1, "groups": [{"key": "decathlon", "sign": -1, "rows": 5, "newest": "2026-11-14", "verdict": "suggested",
  "runs": [{"frequency": "monthly", "length": 0, "extras": 0, "median": 0, "within": 0, "verdict": "too few"},
           {"frequency": "quarterly", "length": 4, "extras": 1, "first": "2025-12-27", "last": "2026-09-27", "median": -4290, "within": 100, "verdict": "suggested"},
           {"frequency": "yearly", "length": 0, "extras": 0, "median": 0, "within": 0, "verdict": "too few"}],
  "suggestion": {"accountId": 1, "counterparty": "Decathlon", "...": "..."}}]}
```
Every group of the account, by key, then sign (income first). `runs` has the candidate of each frequency (`length` kept rows, 0 without a run long enough; `within` the rounded percentage of kept rows within ±10 % of `median`) with its verdict: `suggested`, `too few`, `stale`, `extras` or `amount`. The group's `verdict` is `covered` or `ignored` when an item hides it, else `suggested` when a frequency passes, else the verdict of the first frequency that has a candidate run, else `too few`. `suggestion` is present for a suggested group only. No counterparty IBAN is shown.

### Forecast (0.8-4)
`planning.Forecast` (plan 0.8-3) on the wire: every number with a state belongs to one current account, and nothing in it depends on who asks (only `me` of a contribution member does).

#### `GET /api/planning?scope=&horizon=&month=`
`scope` as for the lists above (`alles` default; `400` "Kies alles, persoonlijk of gedeeld."); `horizon` `3` (default), `6`, `12` or `24` months after the running month (`400` "Kies 3, 6, 12 of 24 maanden."); `month` `YYYY-MM`, default the running month, selects the month whose `days` come back and must be one of the answer's months (the running month to the running month + `horizon`, else `400` "Kies een maand binnen de planning."; a malformed month too). Money is in cents, dates `YYYY-MM-DD` (Brussels); `today` is the server clock's. Answers one forecast per **current** account of the scope the viewer holds, in `GET /api/accounts` order (savings and investment accounts never), `401` without a viewer, and `{"today": …, "accounts": [], "missing": []}` for an empty scope.
```json
{"today": "2026-11-18",
 "accounts": [{"id": 4, "buffer": 60000, "balance": 94608, "balanceDate": "2026-11-18", "dataDate": "2026-11-18",
   "months": [{"month": "2026-11", "start": 52927, "end": 62882, "left": 2882, "state": "ok", "income": 90000, "out": 80045, "saved": 0,
     "low": {"date": "2026-11-30", "balance": 62882, "state": "ok"},
     "high": {"date": "2026-11-01", "balance": 142927, "state": "ok"},
     "lines": [{"key": "today", "amount": 94608, "labels": []}, {"key": "recurringIn", "amount": 0, "labels": []}, "…"],
     "budgets": [{"categoryId": 2, "plan": 55000, "source": "budget", "spent": 29521, "rest": 25479, "average": 26821, "total": 55000, "recurring": 0}],
     "contribution": {"need": 87200, "costs": 80045, "otherIncome": 0, "bufferGap": 7073,
       "members": [{"userId": 1, "name": "Bert", "me": true, "share": 50, "required": 43600},
                   {"userId": 2, "name": "Partner", "me": false, "share": 50, "required": 43600}]}}],
   "days": [{"date": "2026-11-01", "balance": 142927, "state": "ok",
             "items": [{"kind": "booked", "label": "Bijdrage Partner", "amount": 45000, "id": 313}]}],
   "missed": []}],
 "missing": []}
```
- `months` is the running month followed by `horizon` months; `start` is the previous month's end (the running month: the real end of last month), `left` is `end − buffer` (free to spend; negative: "Tekort"), `state` (`ok`, `buffer`, `red`) follows the **end** of the month, `low` is the month's lowest end-of-day balance (the earliest on a tie), `high` (0.9.2-2) its highest in the same shape (the earliest on a tie; both count the past days of the running month) and `income − out − saved` takes `start` to `end`. `lines` are the breakdown rows (`key` `today` or `start`, `recurringIn`, `recurringOut`, `pending`, `planned`, `variable`, `saving`, `end`, `buffer`, `free`, and in the running month `missed`; `labels` the descriptions behind a row, `[]` when none) and `budgets` the variable categories' plan (`source` `budget` or `average`; `spent` is the running month's, 0 later; `average` (0.8.1-2) is the category's average of variable spending over the history months, in cents, 0 without history, whatever `source` says: it is the number "gemiddeld € Y" shows next to a budget; Overzicht's reference of `GET /api/reports/budgets` is another, full-amount average; `capped` (0.9.2-3, left out when 0) is the number of history months capped in `average`, see "The spike rule" below). Every list is `[]`, never `null`.
- **The spike rule** (0.9.2-3), the same for this `average`, an item's amount rule `average` (on the magnitudes of its rows, the sign kept, from 5 rows) and Overzicht's reference: from 5 history months the largest month (the earliest on a tie) is compared with the other months only; when it is above their `Q3 + 1.5 × IQR` (hinge quartiles, rounded half away from zero) **and** at least twice their median, it counts as that fence in the average (capped, never dropped). Not when their median is 0 or less, the high side only, at most one month: two exceptional months are both kept. Capping lowers an average of costs, so the plan, the month ends and a shared account's `contribution` drop with it.
- `budgets` and the budget as a **total** (0.9.1-4): a budget row is the month's total for a top category, the costs of the confirmed expense items assigned to it (`categoryId` of `GET /api/planning/items`, a subcategory rolled up to its top) included. `total` is that row's amount in cents (0 when `source` is `average`) and `recurring` the month's occurrences of the items assigned to the category in cents: every occurrence dated in the month, paid, late, missed or still to come alike (a yearly or quarterly item only in the month it is paid; an item's amount rule `average` counts its average). With a budget `plan` is the **extra**, `max(0, total − recurring)`, what the forecast spreads over the days on top of the items (`spent` is variable spending, rows matched to no item, and `rest` is `max(0, plan − spent)` in the running month); without a budget `plan` is the variable average as before and an assigned item does not change it. A missed occurrence counts in `recurring` although the balance does not move for it, so that month the forecast reserves less than the total until it is paid or no longer listed. Listed are the categories with variable spending, a budget that applies, or an assigned item with an occurrence that month: a budget of 0 and a budget whose extra is 0 are listed (a budget of 0 with nothing spent used to be left out). `total` and `recurring` are account-level, the same for every member. A shared account's `contribution.costs` follows: a budgeted category with assigned items costs `max(total, recurring)`, no longer `total + recurring`.
- `days` holds every day of `month` only (`state` as for a month, from the day's balance); `items.kind` is `booked`, `pending`, `late`, `missed` (shown, balance unchanged), `recurring`, `planned` or `variable` (the daily estimate, `id` 0); `id` is the transaction, recurring item or planned item behind it.
- `missed` lists the occurrences "Verwacht, niet gezien" (`itemId`, `label`, `date`, `amount`): not counted, until a payment arrives or the item's next date passes. `dataDate` is the newest date Saldo has the account's rows for (the newest successful sync; a manual account: its snapshot or newest row), shown as "Stand van …" when it is before today. `balance` is the start of the forecast (the snapshot plus booked rows dated after it, up to today: a booked row dated after today does not count in it, it is part of the day grid when its day comes), not always Start's "Saldo nu" (known limits, plan 0.8).
- `missing` lists the ids of current accounts of the scope without a balance snapshot (they are not in `accounts`).
- `contribution` is on every month of a **shared** account (the flag or more than one member; a flagged account with one member has that member at 100 %) and nowhere else. `costs`, `otherIncome` and `bufferGap` are the engine's `Need` parts in cents, `need` is the total rounded up to whole euros, and each member's `required` is their part in whole euros, rounded up: ⌈need × share / 100⌉, with `share` the stored `contribution_share` or, while none is stored, 100 / members (shown rounded down: 33 for three) and the part ⌈need / members⌉. Members in member order with the names `GET /api/accounts/{id}/contributions` shows, only for accounts the viewer holds. `need` and `required` are the same for every member and for a read-only one; the manager sets the shares (`PUT /api/accounts/{id}/contribution-shares`). The same figures are on `GET /api/accounts/{id}/contributions` (see "Contributions"); `GET /api/alerts` carries the planning alerts (see there).

## Mail images (0.9-1)
### `GET /mail/<file>` (public)
The logo and the two account icons the notification mails point at: `logo.png`, `person.png` (green, personal account) and `people.png` (violet, shared account), PNG because Gmail and Outlook drop SVG. The mails link them as `<public_url>/mail/<file>` (the layout does so only when it is given a base URL). **No session and no data**: mail clients fetch images without cookies, and the files are static, embedded in the binary (`mail.Image`) and looked up by exact file name. `200` with `Content-Type: image/png`, `X-Content-Type-Options: nosniff`, `Cache-Control: public, max-age=86400` and an `ETag` (`304` for a matching `If-None-Match`); `GET` and `HEAD` only (other methods get the web app's `405`). Anything else under `/mail/` (the folder, another name, another case, a deeper or an encoded path) is a plain `404`, never the web app's `index.html` and never a listing. It lives outside `/api/` and is not part of the JSON contract.

## Push (0.9-2)
Web Push to the installed app (RFC 8030/8291/8292, package `server/internal/push`). A subscription belongs to the **session's device**: it is stored, removed and tested for that device only, one per device, at most 10 per user. Signing a device out (`DELETE /api/devices/{id}`, `POST /api/devices/sign-out-others`, `POST /api/auth/logout`, a password change or reset) deletes its subscription in the same transaction; deleting the device or the user deletes it by cascade; the hourly `push-prune` job removes those of devices idle for 90 days (no longer signed in). A push service that answers `404`/`410` (gone) deletes the subscription. Push is **enabled** when the server has a sender and its VAPID key and `public_url` is `https` (a phone subscribes only on an https origin); demo mode uses the fake sender (nothing leaves the demo) and is always enabled; there each demo user gets one stand-in device "Demo-toestel" the first time it subscribes. All routes need a signed-in device and keep the CSRF rule of every other route.

### `GET /api/push/key`
`200 {"key": "<VAPID public key: base64url, uncompressed P-256 point>", "enabled": true | false}`. The key is the `applicationServerKey` for `PushManager.subscribe`. When `enabled` is false the app shows push as unavailable and does not subscribe.

### `PUT /api/push/subscription`
Body: `PushSubscription.toJSON()`, i.e. `{"endpoint": "https://…", "expirationTime": null, "keys": {"p256dh": "…", "auth": "…"}}` (`expirationTime` is accepted and ignored; other unknown fields are refused). `204`. Stored for this device (replacing its earlier one) with the platform from the User-Agent (`android`, `ios`, `other`) and `last_used_at` now. The endpoint must be `https` on port 443 on a known push service (`fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.push.apple.com`, `*.notify.windows.com`), at most 2048 characters; `p256dh` a 65-octet uncompressed P-256 point and `auth` 16 octets (base64url, with or without padding). An endpoint that another row holds (the same browser under another sign-in) is deleted and inserted anew for the caller, never updated: only that browser knows the endpoint. Errors: `400 invalid` "Dit toestel kan geen pushmeldingen krijgen." (endpoint or keys refused, or the session has no device), `400 invalid` "Je hebt al 10 toestellen met pushmeldingen." (10 subscriptions on other devices), `400 invalid` "De gegevens kloppen niet." (bad JSON), `415`, `503 unavailable` "Pushmeldingen zijn niet beschikbaar: Saldo heeft een https-adres nodig." (push not enabled).

### `DELETE /api/push/subscription`
`204`: removes this device's subscription; also when it has none.

### `POST /api/notifications/test`
Sends the generic test push to **this device's** subscription only: payload `{"title": "Testmelding", "body": "Pushmeldingen werken op dit toestel.", "url": "/meldingen", "tone": "info", "tag": "test"}`, TTL 15 minutes, topic `test`. `200 {"sent": true}` (the push service accepted it; in demo mode the fake recorded it, nothing arrives). Errors: `409 conflict` "Pushmeldingen staan uit op dit toestel." (this device has no subscription, or the push service answered that it is gone: it is then deleted), `429 rate_limited` with `Retry-After` (more than 5 sends per user per hour; a `409` does not count), `503 unavailable` (push not enabled, message as above), `500 internal` (another delivery error; logged without the endpoint).

## Notifications (0.9-4)
The Meldingen settings of the signed-in user (package `server/internal/notify`, `settings.go`; the types are the one table `notify.Types`). **Per user only**: the viewer comes from the session, no route takes a user id, and one user's change never reads or writes another's. The push switch of a **device** is not here (it is that device's subscription, see "Push"); the e-mail channel, quiet hours, look-ahead and the chips per type are per user. Nothing is cached: the next `Deliver` and the next planning run read what was saved. Both routes need a signed-in device and keep the rules of every other write (JSON content type, 64 KiB, the cross-origin refusal).

### `GET /api/notifications`
```json
{
  "channels": { "email": true, "quietHours": true },
  "lookahead": 3,
  "groups": [ { "id": "planning", "label": "Planning" }, { "id": "bank", "label": "Bank" }, { "id": "gedeeld", "label": "Gedeeld" },
              { "id": "transacties", "label": "Transacties" }, { "id": "overzicht", "label": "Overzicht" }, { "id": "beveiliging", "label": "Beveiliging" } ],
  "types": [
    { "key": "rood", "name": "Rekening staat rood", "subline": "Als een rekening in de planning onder € 0 zakt", "group": "planning", "dot": "neg", "push": true, "email": true, "emailLocked": false },
    { "key": "device", "name": "Nieuw toestel aangemeld", "subline": "Als iemand inlogt op een nieuw toestel", "group": "beveiliging", "dot": "warn", "push": true, "email": true, "emailLocked": true }
  ]
}
```
(`types` shortened here: the answer lists all eleven.)
- `channels.email` is `users.notify_email` (the e-mail channel; the new-device mail ignores it), `channels.quietHours` is `users.quiet_hours` (a push inside 22:00-07:00 Brussels waits; `device` ignores it) and `lookahead` is `users.lookahead_months`: 1, 3 or 6 (default 3), the planning warnings' look-ahead, also Start's alert.
- `groups` are in screen order; `label` is mixed case (the screen styles it uppercase). `types` follows `notify.Types`: grouped as `groups`, in the order of the screen, and ready to render. `key` is `rood`, `buffer`, `consent`, `stop`, `joined`, `invite`, `contrib`, `cat`, `week`, `month`, `device`; `group` is a `groups[].id`; `dot` is the colour token without its dashes (`neg`, `warn`, `shared`, `green`: `var(--neg)` ...); `name` and `subline` are the Dutch texts of the screen.
- `push` and `email` are the user's **effective** choice: the stored `notification_prefs` row, or the default of the table when there is none (a missing row is the default, not "on"; rows of unknown types are ignored), so the screen never repeats a default. Defaults: `rood`, `consent`, `stop`, `joined`, `invite` push on and e-mail on; `buffer` and `cat` push on, e-mail off; `contrib`, `week` and `month` off and off; `device` on and on. `emailLocked` is true when the e-mail cannot be turned off: only `device`, whose `email` is always true.
- Whether **this device** can show push (a subscription, the browser's permission) comes from `GET /api/push/key` and the browser, not from here: a user without a subscribed device gets no push whatever the chips say.
- Errors: `401 unauthorized`.

### `PUT /api/notifications`
A partial update; the answer is the same shape as `GET`, after the change. Every part is optional:
```json
{ "channels": { "email": false, "quietHours": false }, "lookahead": 6, "types": { "rood": { "push": false }, "week": { "push": true, "email": true } } }
```
- `channels.email` and `channels.quietHours` are booleans; each alone is fine. `lookahead` is 1, 3 or 6. `types` is an object by type key with `push` and/or `email` booleans: the half that is not sent keeps its **current effective value** (the stored row's, or the default's) and the type is stored as an explicit row (`notification_prefs`, upsert per user and type). A type that is named with no `push` or `email`, and `{}`, `{"channels": {}}` or `{"types": {}}`, change nothing (nothing is written, the answer is the current state; a `null` part counts as absent).
- All or nothing: the body is validated first (in this order: `lookahead`, then the type keys in alphabetical order) and applied in **one transaction** with the `users` columns and the type rows. A refused body saves none of its parts.
- Errors: `400 invalid` "Dit soort melding bestaat niet." (a type key that is not one of the eleven, exact case); `400 invalid` "Deze e-mail kan je niet uitzetten." (`email: false` on `device`; `true` is accepted); `400 invalid` "Kies 1, 3 of 6 maanden." (`lookahead` is a number but not 1, 3 or 6); `400 invalid` "De gegevens kloppen niet." (bad JSON, an unknown field anywhere, such as `channels.push`, a wrong type such as `"lookahead": "3"` or `3.5`, or trailing data); `401 unauthorized`; `413 too_large`; `415 unsupported_media_type`; `403 forbidden` for a cross-origin request.
- Not a notification: login codes, invitations and password links always go by e-mail and have no setting; `POST /api/notifications/test` is described under "Push".

## Export (1.0-1)

### `GET /api/export?format=csv|json[&parts=accounts,transactions,categories,rules,recurring,planned,budgets]`
Your own data as a download (Instellingen, Gegevens links to it; no body, no upload). `format` is required; `parts` is a comma-separated subset of the seven names (all when absent). Anything else answers `400 invalid` in Dutch ("Kies het formaat: csv of json." or "Kies onderdelen uit: …"), before anything is read or logged.

**Scope.** The viewer's own accounts (members of a shared account included) and what derives from them, nothing else. Every part is read through the store method behind its list endpoint, so the rows have the API's shapes (amounts in cents, IBANs masked as everywhere, the viewer's own transfer flags and counts) and nothing is scoped a second time:
- `accounts`: as `GET /api/accounts`. It also brings `balances`: the saldo history of the manual accounts, one row per point (`accountId`, `date`, `balance`, `origin`) as `GET /api/accounts/{id}/balances` (a bank account's balance comes from its bank).
- `transactions`: every row of the viewer's accounts, pending and booked, with `splits` (the list endpoint, read page by page).
- `categories`: the shared tree with `archived` and the viewer's own `count`.
- `rules`: the viewer's rules and those of their accounts, as `GET /api/rules`.
- `recurring` and `planned`: the items of the current accounts as `GET /api/planning/items` (without `suggestedCategoryId`, a suggestion and not data) and `GET /api/planning/planned` (from the current month on).
- `budgets` (1.1): ordinary `budgets` and monthly `budgetExtras` of the viewer's current accounts; extras include past and archived/paused records. Ordinary rows retain their list endpoint's active-category filtering.

**JSON** (`application/json`, `Content-Disposition: attachment; filename="saldo-export-YYYY-MM-DD.json"`): one object with `exportedAt` (RFC 3339, UTC) and one array per chosen output: `accounts`, `balances`, `transactions`, `categories`, `rules`, `recurring`, `planned`, `budgets`, `budgetExtras`. An array without rows is `[]`.

**CSV** (`application/zip`, `filename="saldo-export-YYYY-MM-DD.zip"`): one file per array (`accounts.csv`, `balances.csv`, `transactions.csv`, …), `;` as delimiter, CRLF line ends, UTF-8 with a byte order mark (a Belgian Excel opens it correctly). The first row is always the header, the JSON keys in the API's order, so an empty part is a header-only file. A nested value (`splits`, `category`, `members`, …) is one cell of JSON and `null` an empty cell. A text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading `'`, so Excel never runs it as a formula; numbers (a negative amount in cents) are left alone.

**Not exported:** `category_notices` (transient: 60 days, names only), sign-in data and the audit log, devices, push subscriptions, secrets (the Enable Banking key, `secret.key`) and raw import rows.

Both formats answer with `Cache-Control: no-store`. The audit event `data_exported` carries `format=csv parts=accounts,transactions` (the parts exported, in output order) and nothing else. Covered by the privacy suite (`TestExportIsPerViewer`).

## Privacy rules and the route table (0.6-2)
The rules every route keeps, for every user (analysis 2, risk 7):
1. A user sees only the accounts they hold (`account_access`) and what is derived from them: transactions, balances, members, per-viewer counts, suggestions, backfill, imports, rules, alerts, notices, join offers, sync state, search results, `total` and `next`, transfer flags, error codes and messages. Another user's personal accounts and everything of theirs (devices, offers, notices, links, user rules, mappings, suggestions) appear nowhere: not as a name, an id, a masked IBAN, a count, a flag, nor as the difference between two answers.
2. Something the viewer cannot see answers exactly as something that does not exist: the same `404` status, code and message. `403` only for an account the viewer can see but may not change (read-only, or not the manager).
3. Members of a shared account see its full history and its members' names, roles and permissions, and (0.6-5) each member's contribution share, number of claimed senders and amount received from them on that account; nothing else about each other (never another member's sender IBAN). The contributors without Saldo of the account (0.8.1-7) are visible as name, share, received and required; their IBAN only masked and only to the member who added them and to the manager, and no route returns one in full.
4. A read-only member changes nothing.
5. No sum, flag, label or suggestion is computed from accounts the viewer cannot see: transfers match only the viewer's own accounts and overrides, suggestions learn only from the viewer's accounts.

`server/internal/server/privacy_test.go` holds one table, `privacyRows`, with a row per registered route: its kind (`public`, `auth`, `own`, `list`, `byid`, `admin`, `shared-tree`, `fallback`), the check that proves the rules for it, its probes and the other tests that cover it. `TestEveryRouteHasAPrivacyRow` reads the `HandleFunc` patterns from the package's code and fails for a route without a row or a row without a route. `TestPrivacyRoutes` runs every row's probes on a fresh world of three users (Bert, Partner who joined Bert's family account, and Derde whose account is offered to Bert): each probe must reach its route, answer its status, hold none of the other user's sentinel strings, answer another user's id exactly as a missing id without writing, and the owner's same request must not be a `404`. `TestPrivacySentinels` runs every read as both users in five states (baseline, Partner read-only, after Partner left, after Bert deleted the family account, after the admin deleted Partner) and checks that each sentinel shows up for its owner. `TestMatchingIsPerViewer` gives both users the same row and checks that suggestions, backfill, import duplicates, rule previews, category counts, rule ids and opposite-amount transfer matches come from the viewer's own accounts only; `TestTransferIsPerViewer` does the same for the transfer flags and kinds (0.6-3). Documented exceptions: the category tree is shared (any user's category names; removing a category refuses while any split uses it); the admin sees users' names and addresses (`GET /api/users`) and counts in `removal-preview`.
