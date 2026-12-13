#!/usr/bin/env sh
set -eu
exec python3 "$(dirname "$0")/inspect_xmax_balance.py" "$@"
