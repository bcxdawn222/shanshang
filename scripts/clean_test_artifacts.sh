#!/usr/bin/env sh
set -eu
exec python "$(dirname "$0")/clean_test_artifacts.py" "$@"
