# 1.2-1 · Belgian PDF layouts and local worker

| | |
|---|---|
| Version | [1.2 Local receipts](README.md) |
| Status | PDF samples done (10 Dec 2026); the model/hardware benchmark is deferred with RECEIPT-5 |
| Size | M |
| Features | RECEIPT-2, RECEIPT-5 |
| Concepts | import, categorisation-rule, category, transaction, money-and-format, user-and-visibility |
| Depends on | [1.1](../v1.1-receivables-and-planning/README.md) in roadmap order; 1.0 provides backup/export |

## Goal
Prove that a selectable-text PDF can be parsed and classified on the intended Home Assistant hardware without cloud access.

## Steps
1. Collect 20-50 anonymised selectable-text PDFs from Colruyt, Delhaize/AD, Albert Heijn, pharmacies, hardware stores and a restaurant or web shop. Do not commit real receipts or identifying text.
2. Record product lines, dates, decimal formats, VAT, discounts, deposits, returns and totals.
3. Benchmark `pdftotext -layout`, `pdftotext -raw` and PDF metadata on `amd64` and `aarch64`.
4. Benchmark at least two open, CPU-capable small language models on Dutch, French and English abbreviations.
5. Measure cold start, throughput, peak RAM, image size and malformed-text behaviour on the target Home Assistant machine.
6. Build a minimal separate CPU `llama.cpp` companion add-on prototype. Pin the exact Poppler, model and worker versions/hashes.
7. Verify Saldo's fixed-list and manual flow while the companion is absent, stopped or unhealthy.
8. Define the minimal internal contract: `GET /healthz` and `POST /v1/classify`, with one merchant/line and allowed category candidates in and one allowed category/scores out.
9. Produce deterministic fixtures and expected parse/category results.

## Tests
- Fixture tests for extraction text and line classification.
- A smoke test on `amd64` and `aarch64`.
- A measured acceptance time and memory ceiling on the real Home Assistant machine.

## Done when
Selectable text is extracted accurately, constrained category selection works without cloud access, Saldo degrades cleanly without the AI add-on, and the measured optional container fits the target machine.
