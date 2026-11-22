#!/usr/bin/env bash
# Builds or tests the current commit on the build host instead of this machine.
#
#   scripts/remote.sh test           unit and end-to-end suites, output here
#   scripts/remote.sh build > x.tar  the built app, as a tar stream
#
# The Pi this is developed on is for agents, not compilers: a full build and
# the e2e suite there take minutes and starve everything else on it, to the
# point of timing out unrelated test hooks. The Lenovo does both comfortably.
#
# It works from GitHub, not from this checkout, so the commit must be pushed:
# what gets built is then exactly a commit anyone can name, never a working
# tree with something uncommitted in it. Override the host with BUILD_HOST.
set -euo pipefail

MODE=${1:?usage: scripts/remote.sh build|test}
HOST="${BUILD_HOST:-antoine-lenovo-server}"
REPO=https://github.com/Antoinenz/Vitrine.git

cd "$(dirname "$0")/.."

if [ -n "$(git status --porcelain)" ]; then
	echo "Working tree is dirty; commit and push first." >&2
	exit 1
fi

SHA=$(git rev-parse HEAD)
git fetch -q origin
if [ -z "$(git branch -r --contains "$SHA")" ]; then
	echo "$(git rev-parse --short HEAD) is not on GitHub yet; push it first." >&2
	exit 1
fi

echo "Running '$MODE' for $(git rev-parse --short HEAD) on $HOST…" >&2
# Niced: the build host runs other people's things (Minecraft, AirPlay), and a
# build that takes a little longer is better than one that makes them stutter.
ssh -o BatchMode=yes "$HOST" nice -n 10 bash -s -- "$MODE" "$SHA" "$REPO" "$(cat .nvmrc)" \
	< scripts/remote-job.sh
