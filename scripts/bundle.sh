#!/usr/bin/env bash
# Packs a built checkout into what a release is made of: everything a gallery
# needs to run on this kind of machine, dependencies included.
#
#   npm ci && npm run build && npm prune --omit=dev && scripts/bundle.sh
#
# Prints the name of the file it made. `src/lib/server/updates.ts` looks for that
# name, so the two have to agree.
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=$(node -p 'require("./package.json").version')
NAME="vitrine-$VERSION-$(node -p '`${process.platform}-${process.arch}`').tar.gz"

if [ -d node_modules/vite ]; then
	echo "Development dependencies are still installed. Run: npm prune --omit=dev" >&2
	exit 1
fi

tar -czf "$NAME" --owner=0 --group=0 \
	build drizzle node_modules launcher.js package.json package-lock.json LICENSE README.md
echo "$NAME"
