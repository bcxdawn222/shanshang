#!/usr/bin/env sh
set -eu
exec python "$(dirname "$0")/inspect_devices.py" "$@"
