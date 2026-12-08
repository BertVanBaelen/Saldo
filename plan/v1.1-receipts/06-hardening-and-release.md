# 1.1-6 · Hardening, real-device test and release

| | |
|---|---|
| Version | [1.1 Local receipts](README.md) |
| Status | planned |
| Size | S |
| Features | all |
| Concepts | authentication, categorisation-rule, category, design-system, transaction, user-and-visibility |
| Depends on | [1.1-5](05-local-model-review-and-apply.md) |

## Goal
Release the local receipt flow only after hostile-document, hardware, privacy, backup and real-device checks.

## Steps
1. Test damaged PDFs, page/size limits, very long text, malformed objects, parser crashes and worker timeouts.
2. Confirm only one PDF/model job runs at a time and a restart cannot leave it claiming a permanent busy lock.
3. Confirm the parser/model cannot make an outbound request and that receipt text is absent from logs.
4. Confirm the companion exposes no host port, receives no PDF/full receipt, stores no request body and is unnecessary for the normal fixed-list/manual flow.
5. Test phone, desktop, dark/light and installed PWA flows on a real device.
6. Back up and restore Saldo cold with receipt metadata, PDF files and learned mappings.
7. Match and split one real bank transaction from a real local PDF on the Home Assistant server.
8. Record the measured processing time, peak RAM and supported hardware in `saldo/DOCS.md`, including operation without the companion.
9. Update `docs/api.md`, `docs/architecture.md`, `docs/security-baseline.md`, the changelog and the v1.1 status.

## Tests
- Full Go and web gates.
- Full privacy suite with the receipt routes registered.
- Production `npm audit --omit=dev`.
- Multi-arch container build and add-on install/restore test.
- Real-device receipt upload, review, apply and PDF reopen.

## Done when
The full gate passes, backup/restore includes files and metadata, the flow works on a real phone, and the real Home Assistant machine completes a receipt within the measured acceptance target.
