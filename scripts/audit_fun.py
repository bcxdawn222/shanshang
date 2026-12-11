"""Run the gameplay audit against isolated browser fixtures."""
from datetime import datetime
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    node = shutil.which("node")
    if not node:
        raise RuntimeError("Node.js is required")
    commands = [
        [node, "--test", *[str(p) for p in sorted((ROOT / "packages/shared/test").glob("*.test.js"))]],
        [node, str(ROOT / "scripts/audit_fun.mjs")],
    ]
    log_path = logs / f"audit-fun-{datetime.now():%Y%m%d-%H%M%S-%f}.log"
    print(f"Log: {log_path}", flush=True)
    with log_path.open("w", encoding="utf-8") as log:
        for command in commands:
            with subprocess.Popen(command, cwd=ROOT, env=os.environ.copy(), stdout=subprocess.PIPE,
                                  stderr=subprocess.STDOUT, text=True, encoding="utf-8",
                                  errors="replace") as process:
                for line in process.stdout:
                    print(line, end="", flush=True)
                    log.write(line)
                    log.flush()
                if process.wait():
                    return process.returncode
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
