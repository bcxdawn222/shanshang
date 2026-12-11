#!/usr/bin/env sh
set -eu
exec python3 "$(dirname "$0")/reload_nginx.py" "$@"
