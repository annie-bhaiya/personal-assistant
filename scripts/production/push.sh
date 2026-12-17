#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."

if (( $# != 0 )); then
  printf 'Usage: %s\n' "${0##*/}" >&2
  exit 2
fi

require_clean_tree() {
  local changes
  changes=$(git status --porcelain --untracked-files=all)
  if [[ -n $changes ]]; then
    printf 'Commit your intended changes before pushing. The worktree must be clean.\n' >&2
    exit 1
  fi
}

if ! branch_ref=$(git symbolic-ref --quiet HEAD); then
  printf 'Check out the branch you want to push.\n' >&2
  exit 1
fi
commit=$(git rev-parse --verify HEAD)
require_clean_tree

branch=${branch_ref#refs/heads/}
remote=$(git config --get "branch.$branch.remote" || true)
target_ref=$(git config --get "branch.$branch.merge" || true)
remote=${remote:-origin}
target_ref=${target_ref:-$branch_ref}
git remote get-url --push -- "$remote" >/dev/null
if [[ $target_ref != refs/heads/* ]]; then
  printf 'The Git upstream must be a remote branch.\n' >&2
  exit 1
fi

scripts/testing/check.sh
require_clean_tree
if [[ $(git symbolic-ref --quiet HEAD) != "$branch_ref" || $(git rev-parse HEAD) != "$commit" ]]; then
  printf 'The checked-out branch or commit changed during checks. Run the push again.\n' >&2
  exit 1
fi

git push --set-upstream --no-follow-tags -- "$remote" "$branch_ref:$target_ref"
