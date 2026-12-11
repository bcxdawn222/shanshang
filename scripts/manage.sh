#!/usr/bin/env sh
set -eu
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
# voice-agent-check / voice-ui-check 与其他动作共用 Python 日志入口。
exec python "$SCRIPT_DIR/manage.py" "$@"
