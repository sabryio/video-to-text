#!/usr/bin/env sh
# One command: prepare the Electrobun devkit, build the page, launch the app.
set -eu
cd "$(dirname "$0")"
if ! command -v hutch >/dev/null 2>&1; then
	echo "hutch is not on PATH. Install it once:" >&2
	echo "  curl -fsSL https://hutch.blackboard.sh/hutch/install.sh | sh" >&2
	exit 1
fi
if [ ! -d node_modules ]; then
	hutch run install
fi
exec hutch run start
