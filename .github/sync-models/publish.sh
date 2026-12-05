#!/usr/bin/env bash
# Publish a catalog patch against the exact main revision that produced it.
set -euo pipefail
export LC_ALL=C
: "${GH_REPO:?}" "${BOT_NAME:?}" "${BOT_EMAIL:?}"
dir=${1:?Supply a sync artifact directory}

fail() { echo "::error::$*" >&2; exit 1; }

for file in target safe base changes.patch report.md; do
  [[ -f "$dir/$file" && ! -L "$dir/$file" && -s "$dir/$file" ]] || fail "Missing regular artifact file: $file"
done
target=$(<"$dir/target")
safe=$(<"$dir/safe")
base=$(<"$dir/base")
[[ $target =~ ^(catalog|review-[a-z0-9][a-z0-9._-]*)$ ]] || fail 'Invalid sync target'
[[ ${dir##*/} == "sync-$target" ]] || fail 'Artifact directory and target differ'
[[ $safe == true && $target == catalog || $safe == false && $target == review-* ]] || fail 'Invalid target and safety combination'
[[ $base =~ ^[0-9a-f]{40}$ ]] || fail 'Invalid patch base'
branch="automation/sync-$target"
git=(git -c core.hooksPath=/dev/null -c "user.name=$BOT_NAME" -c "user.email=$BOT_EMAIL")
"${git[@]}" check-ref-format "refs/heads/$branch" || fail 'Invalid automation branch'
"${git[@]}" fetch --no-tags --depth=1 origin '+refs/heads/main:refs/remotes/origin/main'
[[ $("${git[@]}" rev-parse origin/main) == "$base" ]] || fail 'main moved since sync generated the patch. Rerun sync.'

# Apply to the index only. No artifact content is checked out or executed.
"${git[@]}" read-tree "$base"
"${git[@]}" apply --cached --binary "$dir/changes.patch" || fail 'Patch no longer applies to main'
listing_changes=""
changed=false
while IFS= read -r -d '' metadata && IFS= read -r -d '' path; do
  changed=true
  read -r old_mode new_mode _ <<< "${metadata#:}"
  [[ $old_mode =~ ^(000000|100644)$ && $new_mode =~ ^(000000|100644)$ ]] || fail "Invalid file mode: $path"
  if [[ $path =~ ^(developers|models|providers)/.+\.toml$ ]]; then
    IFS=/ read -r -a parts <<< "$path"
    for part in "${parts[@]}" "${parts[${#parts[@]}-1]%.toml}"; do
      [[ $part =~ ^[a-z0-9][a-z0-9._-]{0,254}$ && $part != *. && ! $part =~ ^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$) ]] || fail "Windows-unsafe path: $path"
    done
  else
    case $path in
      aliases.toml|.sync/upstream-state.json|coverage/models-dev.json) ;;
      *) fail "Path outside the catalog: $path" ;;
    esac
  fi
  if [[ $safe == true ]]; then
    if [[ $path =~ ^providers/([^/]+)/models/ ]]; then
      provider=${BASH_REMATCH[1]}
      if [[ $old_mode == 000000 ]]; then listing_changes+="$provider created"$'\n'; fi
      if [[ $new_mode == 000000 ]]; then listing_changes+="$provider deleted"$'\n'; fi
    elif [[ $new_mode == 000000 ]]; then
      fail "Safe patch attempts to delete $path"
    fi
  fi
done < <("${git[@]}" diff --cached --raw -z --no-renames "$base" --)
[[ $changed == true ]] || fail 'Empty catalog patch'
counts=$(jq -Rrs '
  split("\n") | map(select(length > 0) | split(" ")) | group_by(.[0])[] |
  [.[0][0], (map(select(.[1] == "created")) | length), (map(select(.[1] == "deleted")) | length)] | @tsv
' <<< "$listing_changes")
while IFS=$'\t' read -r provider created deleted; do
  [[ -n $provider ]] || continue
  (( created <= 10 )) || fail "Safe patch creates too many models for $provider"
  if (( deleted == 0 )); then continue; fi
  total=0
  while IFS= read -r -d '' path; do
    if [[ $path == *.toml ]]; then total=$((total + 1)); fi
  done < <("${git[@]}" ls-tree -r --name-only -z "$base" -- "providers/$provider/models/")
  (( deleted <= 5 && deleted * 2 < total )) || fail "Safe patch deletes too many models for $provider"
done <<< "$counts"

find_pr() {
  gh pr list --repo "$GH_REPO" --base main --head "$branch" --state open --json number,isCrossRepository |
    jq -er 'map(select(.isCrossRepository == false)) | if length > 1 then error("duplicate sync PRs") else .[0].number // "" end'
}
auto_enabled() {
  gh pr view "$1" --repo "$GH_REPO" --json autoMergeRequest --jq '.autoMergeRequest != null'
}

pr=$(find_pr)
if [[ $safe == false && -n $pr ]]; then
  enabled=$(auto_enabled "$pr")
  if [[ $enabled == true ]]; then
    gh pr merge "$pr" --repo "$GH_REPO" --disable-auto
  fi
  [[ $(auto_enabled "$pr") == false ]] || fail "Auto-merge is still enabled for #$pr"
fi

if [[ $target == catalog ]]; then
  title="chore(sync): update model catalog"
else
  title="chore(sync): update $target catalog"
fi
tree=$("${git[@]}" write-tree)
# Reuse an identical remote commit to avoid restarting CI on every scheduled run.
remote=$("${git[@]}" ls-remote origin "refs/heads/$branch")
old_commit=${remote%%$'\t'*}
if [[ -n $old_commit ]]; then
  "${git[@]}" fetch --no-tags --depth=2 origin "refs/heads/$branch"
  old_commit=$("${git[@]}" rev-parse FETCH_HEAD)
fi
if [[ -z $old_commit || $("${git[@]}" show -s --format='%T %P' "$old_commit") != "$tree $base" ]]; then
  commit=$("${git[@]}" commit-tree "$tree" -p "$base" -m "$title")
  "${git[@]}" push --force-with-lease="refs/heads/$branch:$old_commit" origin "$commit:refs/heads/$branch"
fi

labels=automation,catalog-sync
if [[ $safe == false ]]; then labels+=,needs-review; fi
IFS=, read -r -a label_names <<< "$labels"
for label in "${label_names[@]}"; do
  gh label create "$label" --repo "$GH_REPO" --color 0E8A16 --description 'Automated catalog synchronization' >/dev/null 2>&1 || true
done
if [[ -n $pr ]]; then
  gh pr edit "$pr" --repo "$GH_REPO" --title "$title" --body-file "$dir/report.md" --add-label "$labels"
else
  gh pr create --repo "$GH_REPO" --base main --head "$branch" --title "$title" --body-file "$dir/report.md" --label "$labels"
  pr=$(find_pr)
fi
[[ -n $pr ]] || fail "Unable to find the same-repository PR for $branch"
if [[ $safe == true ]]; then
  enabled=$(auto_enabled "$pr")
  if [[ $enabled == false ]]; then
    gh pr merge "$pr" --repo "$GH_REPO" --auto --squash
  fi
else
  [[ $(auto_enabled "$pr") == false ]] || fail "Auto-merge is enabled for review PR #$pr"
fi
echo "$target: #$pr (safe=$safe)" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
