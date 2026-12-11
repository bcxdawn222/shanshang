"""消费者功能浏览器检查入口，日志由manage统一管理。"""
from pathlib import Path
import subprocess
import sys

if __name__ == "__main__":
    raise SystemExit(subprocess.call([sys.executable, str(Path(__file__).with_name("manage.py")), "consumer-ui-check", *sys.argv[1:]]))
