# 1.1-2 · Receipt storage, privacy and API

| | |
|---|---|
| Version | [1.1 Local receipts](README.md) |
| Status | planned |
| Size | M |
| Features | RECEIPT-1 |
| Concepts | account, authentication, shared-account, transaction, user-and-visibility |
| Depends on | [1.1-1](01-spike-local-pdf-and-model.md) |

## Goal
Store and serve PDF receipts privately with the same account visibility and edit rules as transactions.

## Steps
1. Add the receipt, item, mapping and optional job migration with foreign keys and lifecycle rules.
2. Validate the PDF magic bytes, MIME type, byte size, page count and one-file multipart body before writing anything.
3. Store the PDF as `/data/receipts/<opaque-id>.pdf` with `0600` permissions in a `0700` directory.
4. Add authenticated upload, list, metadata, file, match, edit, apply and delete routes.
5. Require view permission for every read and edit permission for upload/remove/category/apply operations.
6. Include personal, shared and read-only accounts in the privacy test inventory.
7. Remove the file after its database delete commits; report orphan-cleanup errors by opaque receipt ID only.
8. Add the fixed internal companion-add-on hostname as build-time/application configuration, not as an arbitrary user-facing URL. Store only an enabled/disabled capability and last health state.
9. Extend export/backup notes so a database without its receipt directory is rejected as incomplete, and a directory without metadata is reported as orphaned. The optional AI add-on has no Saldo receipt data to back up.

## Tests
- Upload limits, wrong file types, duplicate fields and unreadable PDFs.
- Cross-user and shared-account privacy probes for every new route.
- Transaction/account deletion and restore consistency.
- File response headers, filename sanitisation and `no-store`.

## Done when
Another user cannot list, view, infer or delete the receipt, and invalid files do not leave a file or database row behind.
