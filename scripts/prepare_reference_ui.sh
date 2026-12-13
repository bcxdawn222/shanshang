#!/usr/bin/env sh
set -eu
python "$(dirname "$0")/prepare_reference_ui.py" "$@"
