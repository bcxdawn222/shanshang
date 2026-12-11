#!/usr/bin/env sh
set -eu
exec python "$(dirname "$0")/build_kiosk.py" "$@"
