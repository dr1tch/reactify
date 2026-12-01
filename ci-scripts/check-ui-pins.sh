#!/usr/bin/env bash
# Usage: check-ui-pins.sh <base> <head>
# Fails when packages/ui or packages/ui-vue3 changed after that line's last
# "[Automatic] @evercam/ui: release" commit. With GH_TOKEN set, also posts the
# result as the "@evercam/ui pins" commit status on <head>.
set -uo pipefail

base=$(git merge-base "$1" "$2")
head=$(git rev-parse "$2")
state=success
description="Published @evercam/ui is pinned"

for line in ui:2; do
  dir=${line%%:*}
  major=${line##*:}
  src=$(git log -1 --format=%h --invert-grep --grep='^\[Automatic\]' "$base..$head" -- "packages/$dir/")
  if [ -z "$src" ]; then
    continue
  fi
  release=$(git log -1 --format=%h --grep="^\[Automatic\] @evercam/ui: release $major\." "$base..$head")
  if [ -z "$release" ] || ! git merge-base --is-ancestor "$src" "$release"; then
    state=failure
    description="packages/$dir changed in $src after its last release. Re-run 'Build and Publish @evercam/ui'."
    echo "$description"
  fi
done

if [ -n "${GH_TOKEN:-}" ]; then
  gh api "repos/$GITHUB_REPOSITORY/statuses/$head" \
    -f state="$state" -f context="@evercam/ui pins" -f description="${description:0:140}" >/dev/null
fi

[ "$state" = success ]
