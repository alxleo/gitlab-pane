#!/usr/bin/env bash
set -euo pipefail

source=$(git rev-parse HEAD)
test "$source" = "${GITHUB_SHA:?}"
test "${GITHUB_REF:?}" = refs/heads/main

release=refs/remotes/origin/release
tag=$(git tag --points-at "$source" --list 'v[0-9]*')
published=true
if [[ -z $tag ]]; then
  tag=$(node --import ./tools/resolve_ts.ts tools/release_version.ts)
  [[ -n $tag ]] || exit 0
  published=false
fi
[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]

plugin_tag="plugin-$tag"
if [[ $published == false ]]; then
  scratch=$(mktemp -d "${RUNNER_TEMP:?}/gitlab-pane-release.XXXXXX")
  tree="$scratch/tree"
  checkout="$scratch/published"
  cleanup() {
    if [[ -f "$checkout/.git" ]]; then
      git worktree remove --force "$checkout"
    fi
    rm -r "$scratch"
  }
  trap cleanup EXIT

  npm run release-tree -- build "$tree" "${tag#v}"
  node_modules/.bin/claude plugin validate --strict "$tree"
  node_modules/.bin/claude plugin validate --strict "$tree/.claude-plugin/marketplace.json"

  git worktree add --detach "$checkout" "$release"
  git -C "$checkout" rm --quiet -r -- .
  cp -a "$tree/." "$checkout/"
  git -C "$checkout" add --all
  git -C "$checkout" -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    commit --quiet -m "release: $tag" -m "Built from ${GITHUB_REPOSITORY:?}@$source."
  git tag "$tag" "$source"
  git tag "$plugin_tag" "$(git -C "$checkout" rev-parse HEAD)"

  auth=$(printf 'x-access-token:%s' "${GITHUB_TOKEN:?}" | base64 | tr -d '\n')
  printf '::add-mask::%s\n' "$auth"
  git -c "http.extraheader=AUTHORIZATION: basic $auth" push --atomic origin \
    "refs/tags/$plugin_tag:refs/heads/release" "refs/tags/$tag" "refs/tags/$plugin_tag"
fi

# If the GitHub Release call fails, the source and marketplace tags already identify the same release.
# A fresh checkout of this commit resumes here using those refs.
git merge-base --is-ancestor "refs/tags/$plugin_tag" "$release"
if ! gh release view "$tag" >/dev/null 2>&1; then
  latest=false
  if [[ $(git rev-parse "refs/tags/$plugin_tag^{commit}") == "$(git rev-parse "$release")" ]]; then
    latest=true
  fi
  gh release create "$tag" --verify-tag --generate-notes "--latest=$latest"
fi
