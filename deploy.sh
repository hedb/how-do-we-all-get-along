#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

npm test

if [[ -z "$(git status --porcelain)" ]]; then
  echo 'Tests passed. No uncommitted changes.'
  exit 0
fi

git status --short
printf '\nCommit message (blank cancels): '
if ! IFS= read -r message || [[ -z "${message//[[:space:]]/}" ]]; then
  echo 'Commit cancelled. Changes left uncommitted.'
  exit 1
fi

git add -A
git commit -m "$message"
