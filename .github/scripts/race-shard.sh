#!/usr/bin/env bash
# Runs shard $1 of $2 of the race-detector tests (go test -race -short ./...).
# The top-level test names of all packages are sorted and dealt round-robin over
# the shards, so every test runs in exactly one shard and the slow packages
# (server, ledger, notify) are spread over all of them. Run from server/.
set -euo pipefail
shard="$1" total="$2"

# Test, Fuzz (seed corpus) and Example functions; benchmarks do not run without -bench.
mapfile -t names < <(go test -short -list '.*' ./... | grep -E '^(Test|Fuzz|Example)' | sort -u)
test "${#names[@]}" -gt 0 || { echo "::error::no tests found"; exit 1; }

mine=()
for i in "${!names[@]}"; do
  if (( i % total == shard )); then mine+=("${names[$i]}"); fi
done
echo "Shard $((shard + 1))/$total: ${#mine[@]} of ${#names[@]} tests"
test "${#mine[@]}" -gt 0 || exit 0

pattern="^($(IFS='|'; echo "${mine[*]}"))\$"
go test -race -short -timeout 30m -run "$pattern" ./...
