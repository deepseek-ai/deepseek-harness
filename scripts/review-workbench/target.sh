#!/usr/bin/env bash
# Run from the selected default-branch revision in both jobs. Only GitHub supplies the two object IDs.
set -euo pipefail
if [[ ! "${PULL_NUMBER:-}" =~ ^[1-9][0-9]*$ ]]; then
  echo 'Enter a positive PR number.' >&2
  exit 1
fi
umask 077
if ! pull=$(gh api "repos/$GITHUB_REPOSITORY/pulls/$PULL_NUMBER" --jq '
  {number,title,state,draft,changed_files,additions,deletions,commits,author:.user.login,
   base:{ref:.base.ref,sha:.base.sha},head:{ref:.head.ref,sha:.head.sha}}' 2>"$RUNNER_TEMP/lookup.err"); then
  if grep -q 'HTTP 404' "$RUNNER_TEMP/lookup.err"; then
    echo "Pull request #$PULL_NUMBER was not found in this repository." >&2
  else
    echo "Could not read pull request #$PULL_NUMBER. Check GitHub access." >&2
    cat "$RUNNER_TEMP/lookup.err" >&2
  fi
  exit 1
fi
if ! jq -e --arg pr "$PULL_NUMBER" '.state == "open" and (.number | tostring) == $pr' <<< "$pull" >/dev/null; then
  echo 'Select an open PR in this repository. Drafts are supported.' >&2
  exit 1
fi
if [[ "$GITHUB_EVENT_NAME" == pull_request ]]; then
  if ! jq -e --arg head "$EVENT_HEAD" --arg ref "$EVENT_BASE" \
    '.head.sha == $head and .base.ref == $ref' <<< "$pull" >/dev/null; then
    echo "PR #$PULL_NUMBER moved since this event. Use the latest run." >&2
    exit 1
  fi
fi
base=$(jq -r .base.sha <<< "$pull")
head=$(jq -r .head.sha <<< "$pull")
oid='^([a-f0-9]{40}|[a-f0-9]{64})$'
if [[ ! "$base" =~ $oid ]]; then
  echo "Missing or invalid base.sha for PR #$PULL_NUMBER." >&2
  exit 1
fi
if [[ ! "$head" =~ $oid ]]; then
  echo "Missing or invalid head.sha for PR #$PULL_NUMBER." >&2
  exit 1
fi
if ! merge_base=$(gh api "repos/$GITHUB_REPOSITORY/compare/$base...$head?per_page=1" --jq .merge_base_commit.sha); then
  echo "Could not compare the base and head of PR #$PULL_NUMBER." >&2
  exit 1
fi
if [[ ! "$merge_base" =~ $oid ]]; then
  echo "Missing or invalid merge base for PR #$PULL_NUMBER." >&2
  exit 1
fi
jq --arg merge "$merge_base" '. + {mergeBase: $merge}' <<< "$pull" > "$RUNNER_TEMP/target.json"
printf 'head=%s\nmerge_base=%s\n' "$head" "$merge_base" >> "$GITHUB_OUTPUT"
