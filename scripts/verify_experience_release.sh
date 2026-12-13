#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
exec python scripts/verify_experience_release.py "$@"
