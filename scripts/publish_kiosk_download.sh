#!/usr/bin/env sh
set -eu
exec python "$(dirname "$0")/publish_kiosk_download.py" "$@"
