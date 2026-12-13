#!/usr/bin/env sh
set -eu
exec python "$(dirname "$0")/connect_migration_host.py" "$@"
