#!/usr/bin/env bash
#
# The checks that have to pass before this fork's main is deployed.
#
# Scoped to what the fork actually changes (worker + db + sdk + mcp-server) plus
# the two invariants that break silently on an upstream merge:
#
#   - bootstrap.sql must still match a full migration replay (packages/db tests)
#   - fork-local migrations must still obey the additive-only policy
#
# Run after every upstream sync and before pushing to main.
#
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

pass() { printf '\033[32m  ok\033[0m  %s\n' "$*"; }
fail() { printf '\033[31mfail\033[0m  %s\n' "$*" >&2; FAILED=1; }
FAILED=0

step() {
  local label="$1"; shift
  if "$@" >/tmp/verify-fork.log 2>&1; then
    pass "$label"
  else
    fail "$label"
    tail -20 /tmp/verify-fork.log | sed 's/^/      /' >&2
  fi
}

echo "Typecheck"
for pkg in apps/worker packages/db packages/sdk packages/mcp-server; do
  step "$pkg" npx tsc --noEmit -p "$pkg/tsconfig.json"
done

echo "Tests"
step "worker" pnpm --filter worker test
step "db" pnpm --filter @line-crm/db test

echo "Migration policy"
step "additive-only" npx tsx scripts/check-migrations.ts

if [[ "$FAILED" -ne 0 ]]; then
  printf '\n\033[31mVerification failed.\033[0m Do not deploy this tree.\n' >&2
  exit 1
fi

printf '\n\033[32mAll checks passed.\033[0m\n'
