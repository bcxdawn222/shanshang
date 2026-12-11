#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")/.."
exec python scripts/package_buyout.py "$@"
