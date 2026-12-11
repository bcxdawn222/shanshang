"""记录本机直连域名的 HTTP、HTTPS 结果，不绕过证书或备案检查。"""
import argparse
from datetime import datetime
import logging
from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", action="append", help="仅检查指定入口，可重复传入")
    args = parser.parse_args()
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    path = logs / f"domain-direct-{datetime.now():%Y%m%d-%H%M%S}.log"
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", handlers=[
        logging.FileHandler(path, encoding="utf-8"), logging.StreamHandler(),
    ])
    curl = shutil.which("curl.exe") or shutil.which("curl")
    if not curl:
        raise RuntimeError("未找到 curl")
    urls = args.url or ("http://ntylxxgc.top/mc/", "http://www.ntylxxgc.top/mc/",
                       "https://ntylxxgc.top/mc/", "https://www.ntylxxgc.top/mc/",
                       "http://47.100.226.164/mc/", "http://47.116.6.0/mc/",
                       "http://47.116.6.0/sl/api/health")
    for url in urls:
        result = subprocess.run([curl, "-sS", "-i", "--connect-timeout", "10", "--max-time", "20", url],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=False)
        logging.info("%s exit=%s\n%s", url, result.returncode,
                     result.stdout.decode("utf-8", errors="replace")[:3000])
    logging.info("本机直连检查日志：%s", path)


if __name__ == "__main__":
    main()
