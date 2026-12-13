#!/usr/bin/env sh
set -eu
exec python "$(dirname "$0")/migrate_platform.py" "$@"
