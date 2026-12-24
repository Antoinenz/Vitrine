#!/usr/bin/env bash
# Runs on the build host, fed over SSH by scripts/remote.sh. Not run directly.
#
# Builds or tests one pushed commit from a fresh clone, inside a single
# throwaway directory that is deleted on exit, whatever happens. Node, the npm
# cache and Playwright's browser all live in that directory too, so the host
# is left exactly as it was found: it has other jobs, and nothing of ours
# should accumulate on it.
#
# In `build` mode stdout is the built app as a tar stream, so everything else
# goes to stderr.
set -euo pipefail

MODE=$1 SHA=$2 REPO=$3 NODE_MAJOR=$4

WORK=$(mktemp -d /tmp/vitrine-job-XXXXXX)
trap 'rm -rf "$WORK"' EXIT
cd "$WORK"

case $(uname -m) in
	x86_64) ARCH=x64 ;;
	aarch64) ARCH=arm64 ;;
	*) echo "Unsupported architecture $(uname -m)" >&2; exit 1 ;;
esac

VERSION=$(curl -fsSL https://nodejs.org/dist/index.json \
	| grep -o "\"version\":\"v${NODE_MAJOR}\.[0-9.]*\"" | head -1 | cut -d'"' -f4)
echo "Node $VERSION ($ARCH) into $WORK" >&2
curl -fsSL "https://nodejs.org/dist/$VERSION/node-$VERSION-linux-$ARCH.tar.xz" | tar -xJ
export PATH="$WORK/node-$VERSION-linux-$ARCH/bin:$PATH"
export npm_config_cache="$WORK/npm-cache"
export PLAYWRIGHT_BROWSERS_PATH="$WORK/browsers"
# The suites keep their databases in the temporary directory, which is the
# host's own unless told otherwise.
export TMPDIR="$WORK/tmp"
mkdir "$TMPDIR"

git clone -q --filter=blob:none "$REPO" src
cd src
git checkout -q "$SHA"
echo "Installing dependencies for $(git log -1 --format='%h %s')…" >&2
npm ci --no-audit --no-fund >&2

case $MODE in
	build)
		npm run build >&2
		tar -c build drizzle launcher.js package.json package-lock.json
		;;
	test)
		# The browser first: the unit suite has a browser project of its own.
		npx playwright install chromium webkit >&2
		# Safari's engine wants one library this host does not have. Unpacked in here
		# rather than installed, for the same reason as everything else.
		mkdir "$WORK/libs"
		(cd "$WORK/libs" && apt-get download libwoff1 >&2 && dpkg -x libwoff1*.deb .)
		LD_LIBRARY_PATH=$(dirname "$(find "$WORK/libs" -name 'libwoff2dec.so*' | head -1)")
		export LD_LIBRARY_PATH PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1
		# Half a gigabyte has just been written, and the first test to ask for its
		# database to be safely on disk would wait behind all of it, past its limit.
		sync
		npx vitest run >&2
		npx playwright test >&2
		;;
	*)
		echo "Unknown mode $MODE" >&2
		exit 1
		;;
esac
