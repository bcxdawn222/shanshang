#!/usr/bin/env sh
set -eu
python "$(dirname "$0")/compare_reference_ui.py" "$@"
