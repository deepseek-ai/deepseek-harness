#!/usr/bin/env bash
# Run from the selected default-branch revision in both jobs. Only GitHub supplies the two object IDs.
set -euo pipefail
if [[ ! "$PULL_NUMBER" =~ ^[1-9][0-9]*$ ]]; then
  echo 'Enter a positive PR number.' >&2
  exit 1
fi
umask 077
pull=$(gh api "repos/$GITHUB_REPOSITORY/pulls/$PULL_NUMBER" --jq '
  {number,title,state,draft,changed_files,additions,deletions,commits,author:.user.login,
   base:{ref:.base.ref,sha:.base.sha},head:{ref:.head.ref,sha:.head.sha}}')
if ! jq -e --arg pr "$PULL_NUMBER" '.state == "open" and (.number | tostring) == $pr' <<< "$pull" >/dev/null; then
  echo 'Select an open PR in this repository. Drafts are supported.' >&2
  exit 1
fi
base=$(jq -er .base.sha <<< "$pull")
head=$(jq -er .head.sha <<< "$pull")
[[ "$base" =~ ^[a-f0-9]{40}$ && "$head" =~ ^[a-f0-9]{40}$ ]]
merge_base=$(gh api "repos/$GITHUB_REPOSITORY/compare/$base...$head?per_page=1" --jq .merge_base_commit.sha)
[[ "$merge_base" =~ ^[a-f0-9]{40}$ ]]
jq --arg merge "$merge_base" '. + {mergeBase: $merge}' <<< "$pull" > "$RUNNER_TEMP/target.json"
printf 'head=%s\nmerge_base=%s\n' "$head" "$merge_base" >> "$GITHUB_OUTPUT"
