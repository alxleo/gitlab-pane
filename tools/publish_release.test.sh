#!/usr/bin/env bash
set -euo pipefail

repo=$(pwd)
scratch=$(mktemp -d)
trap 'rm -r "$scratch"' EXIT
export RUNNER_TEMP="$scratch" GITHUB_REPOSITORY=fixture/gitlab-pane GITHUB_TOKEN=fixture
unset GH_TOKEN
export GITHUB_ACTIONS=true GITHUB_EVENT_NAME=push GITHUB_REF=refs/heads/main
export RELEASE_FIXTURE="$scratch" PATH="$scratch/bin:$PATH"
mkdir "$scratch/bin"

# The workflow tests the real tree with both clients. Here, keep the build and API fake
# so a rejected atomic push and a failed GitHub Release can be tested against real Git.
cat > "$scratch/bin/npm" <<'SH'
#!/bin/sh
set -eu
test "$*" = "run release-tree -- build $5 0.4.5"
mkdir "$5"
printf '%s\n' "$6" > "$5/version"
SH
cat > "$scratch/bin/gh" <<'SH'
#!/bin/sh
set -eu
test "$1" = release
test "$3" = v0.4.5
if [ "$2" = view ]; then
  test -f "$RELEASE_FIXTURE/published"
else
  test "$2" = create
  test "$4" = --verify-tag
  test "$6" = --latest=true
  test -f "$RELEASE_FIXTURE/allow-create"
  printf '%s\n' "$3" >> "$RELEASE_FIXTURE/published"
fi
SH
chmod +x "$scratch/bin/npm" "$scratch/bin/gh"

remote="$scratch/remote.git"
seed="$scratch/seed"
git init --quiet --bare --initial-branch=main "$remote"
git clone --quiet "$remote" "$seed"
mkdir "$seed/tools"
cp tools/{publish_release.sh,release_version.ts,resolve_ts.ts} "$seed/tools/"
printf '{"type":"module"}\n' > "$seed/package.json"
git -C "$seed" config user.name Fixture
git -C "$seed" config user.email fixture@users.noreply.github.com
git -C "$seed" add .
git -C "$seed" commit --quiet -m 'chore: baseline'
old=$(git -C "$seed" rev-parse HEAD)
git -C "$seed" tag v0.4.4
git -C "$seed" tag plugin-v0.4.4
git -C "$seed" push --quiet origin HEAD:refs/heads/release --tags
git -C "$seed" commit --quiet --allow-empty -m 'feat: add a pane action'
git -C "$seed" push --quiet origin main
GITHUB_SHA=$(git -C "$seed" rev-parse HEAD)
export GITHUB_SHA

attempt() {
  local checkout="$scratch/$1"
  shift
  git clone --quiet "$remote" "$checkout"
  git -C "$checkout" switch --quiet --detach "$GITHUB_SHA"
  mkdir -p "$checkout/node_modules/.bin"
  ln -s "$repo/node_modules/semantic-release" "$checkout/node_modules/semantic-release"
  ln -s "$repo/node_modules/conventional-changelog-conventionalcommits" "$checkout/node_modules/conventional-changelog-conventionalcommits"
  ln -s /usr/bin/true "$checkout/node_modules/.bin/claude"
  (cd "$checkout" && env "$@" bash tools/publish_release.sh)
}

reject_without_publishing() {
  if attempt "$@"; then exit 1; fi
  test "$(git -C "$remote" rev-parse release)" = "$old"
  test -z "$(git -C "$remote" tag --list '*0.4.5')"
}

reject_without_publishing wrong-sha "GITHUB_SHA=$old"

hook="$remote/hooks/update"
cat > "$hook" <<'SH'
#!/bin/sh
test "$1" != refs/tags/plugin-v0.4.5
SH
chmod +x "$hook"
reject_without_publishing rejected
unlink "$hook"

if attempt api-failure; then exit 1; fi
published=$(git -C "$remote" rev-parse release)
test "$published" != "$old"
test "$(git -C "$remote" rev-parse v0.4.5)" = "$GITHUB_SHA"
test "$(git -C "$remote" rev-parse plugin-v0.4.5)" = "$published"
test "$(git -C "$remote" show release:version)" = 0.4.5

touch "$scratch/allow-create"
if attempt wrong-ref GITHUB_REF=refs/heads/other; then exit 1; fi
test ! -e "$scratch/published"
attempt retry
attempt repeat
test "$(git -C "$remote" rev-parse release)" = "$published"
test "$(cat "$scratch/published")" = v0.4.5
