#!/usr/bin/env sh
set -eu
exec python "$(dirname "$0")/assign_device_merchant.py" "$@"
