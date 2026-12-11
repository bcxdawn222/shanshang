"""只读检查生产服饰可见条件，输出不含账号凭证的统计。"""
import argparse
from datetime import datetime
import logging
import ipaddress
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
QUERY = """
PRAGMA query_only=ON;
SELECT '余额隐藏门槛' AS item, COALESCE(
  (SELECT value FROM setting WHERE key='hide_threshold'), '5') AS points;
SELECT m.account_id AS merchant_id, a.status AS account_status,
  m.balance_milli / 1000.0 AS balance_points
  FROM merchant m JOIN account a ON a.id=m.account_id;
SELECT gender, status, placement, COUNT(*) AS records,
  SUM(CASE WHEN available_at <= CAST(strftime('%s','now') AS INTEGER)*1000 THEN 1 ELSE 0 END) AS review_time_reached
  FROM garment WHERE deleted_at IS NULL GROUP BY gender, status, placement;
SELECT g.gender, COUNT(*) AS visible_items
  FROM garment g JOIN account a ON a.id=g.merchant_id JOIN merchant m ON m.account_id=g.merchant_id
  WHERE g.deleted_at IS NULL AND g.placement='display' AND g.status='ready'
    AND g.available_at <= CAST(strftime('%s','now') AS INTEGER)*1000 AND a.status='approved'
    AND m.balance_milli >= ROUND(COALESCE(
      (SELECT CAST(value AS REAL) FROM setting WHERE key='hide_threshold' AND value<>''),5)*1000)
  GROUP BY g.gender;
"""


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", required=True)
    parser.add_argument("--bind-address", type=ipaddress.ip_address, help="本机 SSH 出口地址")
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_.@-]+", args.host):
        parser.error("SSH 主机格式错误")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    log_path = logs / f"catalog-inspect-{datetime.now():%Y%m%d-%H%M%S}.log"
    logging.basicConfig(level=logging.INFO, handlers=[
        logging.FileHandler(log_path, encoding="utf-8"), logging.StreamHandler(),
    ])
    network_options = ["-o", f"BindAddress={args.bind_address}"] if args.bind_address else []
    result = subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", *network_options, args.host,
                             "sqlite3 -readonly -header -column /var/lib/shanshang/shanshang.db"],
                            input=QUERY.encode(), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=45)
    logging.info("%s\n%s", args.host, result.stdout.decode("utf-8", errors="replace"))
    result.check_returncode()
    logging.info("完整日志：%s", log_path)


if __name__ == "__main__":
    main()
