"""只读核对线上设备码、绑定状态和最近设备管理操作，不读取凭证。"""
import argparse
from datetime import datetime
import ipaddress
import logging
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
QUERY = """
PRAGMA query_only=ON;
SELECT COUNT(*) AS device_count FROM device;
SELECT d.id, d.code, d.status, d.name, d.location, d.shell_code,
  a.username AS merchant_account,
  datetime(d.created_at/1000,'unixepoch','+8 hours') AS created_at_utc8,
  datetime(d.last_seen_at/1000,'unixepoch','+8 hours') AS last_seen_at_utc8
  FROM device d LEFT JOIN account a ON a.id=d.merchant_id ORDER BY d.id DESC LIMIT 40;
SELECT action, target_id, datetime(created_at/1000,'unixepoch','+8 hours') AS created_at_utc8
  FROM audit_log WHERE action LIKE 'device.%' ORDER BY id DESC LIMIT 15;
"""


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", required=True)
    parser.add_argument("--bind-address", type=ipaddress.ip_address)
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_.@-]+", args.host):
        parser.error("SSH 主机格式错误")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    log_path = logs / f"devices-inspect-{datetime.now():%Y%m%d-%H%M%S}.log"
    logging.basicConfig(level=logging.INFO, handlers=[
        logging.FileHandler(log_path, encoding="utf-8"), logging.StreamHandler(),
    ])
    network_options = ["-o", f"BindAddress={args.bind_address}"] if args.bind_address else []
    result = subprocess.run(
        ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", *network_options, args.host,
         "sqlite3 -readonly -header -column /var/lib/shanshang/shanshang.db"],
        input=QUERY.encode(), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=45,
    )
    logging.info("%s\n%s", args.host, result.stdout.decode("utf-8", errors="replace"))
    result.check_returncode()
    logging.info("完整日志：%s", log_path)


if __name__ == "__main__":
    main()
