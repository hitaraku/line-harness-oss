#!/usr/bin/env bash
#
# Merge Shudesu/line-harness-oss main into this fork.
#
# Why a script instead of a plain `git merge`: two files under packages/db are
# GENERATED from schema.sql + migrations/*.sql —
#
#   packages/db/bootstrap.sql
#   packages/db/bootstrap-meta.json
#
# Any upstream release that adds a migration rewrites both, and this fork has
# its own migration in them too, so a textual conflict is close to guaranteed on
# every sync. Hand-merging generated SQL is how a schema quietly drifts out of
# sync with the migration chain it is supposed to mirror. The correct resolution
# is always "throw both sides away and regenerate", which is what this does —
# and then `packages/db/test/bootstrap.test.ts` proves the result matches a full
# migration replay.
#
# Everything else is left to a normal merge: a real conflict in hand-written
# code is a decision for a person, not a script.
#
# Usage:
#   ./scripts/sync-upstream.sh              # merge onto a new sync branch
#   ./scripts/sync-upstream.sh --on-current # merge into the current branch
#
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

UPSTREAM_REMOTE="upstream"
UPSTREAM_BRANCH="main"
GENERATED=("packages/db/bootstrap.sql" "packages/db/bootstrap-meta.json")

info()  { printf '\033[36m==>\033[0m %s\n' "$*"; }
warn()  { printf '\033[33m!!!\033[0m %s\n' "$*"; }
fail()  { printf '\033[31mERR\033[0m %s\n' "$*" >&2; exit 1; }

# --- preconditions ----------------------------------------------------------
if [[ -n "$(git status --porcelain)" ]]; then
  fail "Working tree is not clean. Commit or stash first — a merge on top of local edits is not recoverable by this script."
fi

if ! git remote get-url "$UPSTREAM_REMOTE" >/dev/null 2>&1; then
  fail "No '$UPSTREAM_REMOTE' remote. Add it: git remote add $UPSTREAM_REMOTE https://github.com/Shudesu/line-harness-oss.git"
fi

info "Fetching $UPSTREAM_REMOTE/$UPSTREAM_BRANCH"
git fetch "$UPSTREAM_REMOTE" "$UPSTREAM_BRANCH" --quiet

if git merge-base --is-ancestor "$UPSTREAM_REMOTE/$UPSTREAM_BRANCH" HEAD; then
  info "Already up to date with upstream. Nothing to do."
  exit 0
fi

BEHIND="$(git rev-list --count "HEAD..$UPSTREAM_REMOTE/$UPSTREAM_BRANCH")"
info "$BEHIND upstream commit(s) to merge"

# --- branch -----------------------------------------------------------------
if [[ "${1:-}" != "--on-current" ]]; then
  # No Date.now() equivalent worry here, but keep the name sortable.
  BRANCH="upstream/sync-$(date -u +%Y%m%d-%H%M%S)"
  info "Creating $BRANCH"
  git switch -c "$BRANCH" --quiet
fi

# --- merge ------------------------------------------------------------------
if git merge --no-edit "$UPSTREAM_REMOTE/$UPSTREAM_BRANCH"; then
  info "Merged cleanly."
else
  info "Merge stopped with conflicts — checking whether they are only the generated files."

  CONFLICTED="$(git diff --name-only --diff-filter=U)"
  REMAINING="$CONFLICTED"
  for file in "${GENERATED[@]}"; do
    REMAINING="$(printf '%s\n' "$REMAINING" | grep -vFx "$file" || true)"
  done

  if [[ -n "$(printf '%s' "$REMAINING" | tr -d '[:space:]')" ]]; then
    warn "Conflicts outside the generated files:"
    printf '%s\n' "$REMAINING" | sed 's/^/    /'
    warn "Resolve these by hand, then run:"
    warn "    pnpm --dir packages/db generate:bootstrap"
    warn "    git add -A && git commit"
    warn "    ./scripts/verify-fork.sh"
    exit 1
  fi

  info "Only generated files conflict — regenerating from schema + migrations."
  # Take our side to get a parseable file on disk; the content is replaced
  # wholesale by the generator on the next line anyway.
  for file in "${GENERATED[@]}"; do
    git checkout --ours -- "$file" 2>/dev/null || true
    git add -- "$file"
  done
  pnpm --dir packages/db generate:bootstrap
  git add -- "${GENERATED[@]}"
  git commit --no-edit
  info "Merge committed with regenerated bootstrap."
fi

# --- verify -----------------------------------------------------------------
info "Verifying"
"$REPO_ROOT/scripts/verify-fork.sh"

info "Done. Push with:  git push -u origin \$(git branch --show-current)"
