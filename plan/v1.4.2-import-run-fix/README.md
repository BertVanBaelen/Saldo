# Version 1.4.2 · Import run fix

**After this version** one file imported over several accounts is always one run in the import history, so "Alles ongedaan maken" removes the whole file.

Status: **built, to verify** on the branch `fix-import-run-second-boundary` (22 December 2026, version 1.4.2 set; PR #46, not merged yet). No migration, no new option, no change to Home AI or to contract v1, so no backup note. Roadmap: [../README.md](../README.md).

## What was wrong
A run is the batches of one file with the same creator and the same creation second (`Batches()` and `undoBatches()` in `server/internal/ledger`). Each batch took its time from the database default at its own insert, so a second boundary between two inserts of one multi-account import split it in two. It was found as a flaky test (`TestImportRunIsPerViewer` in the `race (0)` shard of the CI run of PR #45); `TestUndoRun` is the same family.

## Features
| Id | Feature | Phase |
|---|---|---|
| FIX-1 | `ImportFiles` reads the creation time once (`importTime`) and gives it to every batch; `TestImportFilesStampEveryPartWithOneTime` moves the clock to a later second at every call and checks one read, one time on both batches, one run and a whole undo | 1.4.2-1 |

## Not changed
- The column default of `import_batches.created_at` stays: nothing else inserts a batch.
- Imports that were already split stay split: no stored time is rewritten.
- Two imports of the same file by the same user in the same second still group as one run: that is the existing rule.
