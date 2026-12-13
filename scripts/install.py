"""按锁文件安装独立交付副本依赖，日志写入logs。"""
from datetime import datetime
import logging
from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    logging.basicConfig(level=logging.INFO, handlers=[
        logging.FileHandler(logs / f"install-{datetime.now():%Y%m%d-%H%M%S}.log", encoding="utf-8"),
        logging.StreamHandler(),
    ])
    npm = shutil.which("npm.cmd") or shutil.which("npm")
    if not npm:
        raise RuntimeError("请先安装Node.js 22.18或更高版本及npm")
    for app in ("server", "admin", "device"):
        result = subprocess.run([npm, "ci"], cwd=ROOT / "apps" / app,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, encoding="utf-8", errors="replace")
        logging.info("%s依赖安装：\n%s", app, result.stdout)
        result.check_returncode()


if __name__ == "__main__":
    main()
