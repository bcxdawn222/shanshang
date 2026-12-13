#!/usr/bin/env sh
set -eu
exec python "$(dirname "$0")/prepare_head_runtime.py" "$@"
