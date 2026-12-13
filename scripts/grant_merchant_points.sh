#!/usr/bin/env sh
set -eu
exec python3 "$(dirname "$0")/grant_merchant_points.py" "$@"
