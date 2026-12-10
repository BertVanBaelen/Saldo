# 1.2-4 · Transaction matching and fixed-list learning

| | |
|---|---|
| Version | [1.2 Local receipts](README.md) |
| Status | learned list built (RECEIPT-4, 10 Dec 2026); the PDF-to-payment match built the same evening (`POST /api/receipts/match`, Kassabon koppelen, Android share target); a suggestion from the transaction side (RECEIPT-3) and the mapping screen deferred |
| Size | M |
| Features | RECEIPT-3, RECEIPT-4 |
| Concepts | account, categorisation-rule, category, shared-account, transaction, user-and-visibility |
| Depends on | [1.2-3](03-pdf-extraction-and-parser.md) |

## Goal
Match a receipt to the intended booked transaction and learn private, repeatable line mappings before any local model call.

## Steps
1. Rank candidate transactions in the selected accessible account by absolute amount, nearby date and then merchant similarity.
2. Require the user to select or confirm one candidate; never attach automatically.
3. Normalise receipt line text consistently for diacritics, spaces, punctuation and common Dutch/French abbreviations.
4. Add user-owned exact and normalised merchant/product mappings to Saldo category IDs.
5. Try fixed mappings first and record the decision source on the receipt item.
6. Let the user edit, disable or delete mappings and see when each was last confirmed.
7. Update mappings only from an explicit confirmation; contradictory corrections are shown and require another confirmation before replacing a learned mapping.

## Tests
- Candidate privacy: no transaction outside the selected accessible account can rank.
- Exact/normalised mapping precedence and duplicate mappings.
- Mapping lifecycle when a category is deleted, merged, **archived** or changed in type: since 0.9.2 an archived category (`archived: true` in `GET /api/categories`, the only place to read it) is treated like a change in type, so a mapping to it stops matching (and is kept for when it is restored); a restore resumes it.
- A second receipt with a corrected line categorises without model inference.

## Done when
Repeating the same merchant/product line uses the local fixed list and unknown lines alone proceed to the model fallback.
