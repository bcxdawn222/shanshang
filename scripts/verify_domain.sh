#!/usr/bin/env sh
set -eu
exec python "$(dirname "$0")/verify_domain.py" "$@"
