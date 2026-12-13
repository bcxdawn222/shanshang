"""Restore a server backup into an isolated directory and record checks."""

import argparse
from dataclasses import asdict, dataclass
from datetime import datetime
import json
from pathlib import Path, PurePosixPath
import re
import shlex
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


@dataclass(frozen=True)
class BackupChecks:
    integrity: str
    foreign_key_errors: int
    merchant_count: int
    garment_count: int
    ledger_count: int
    ledger_mismatches: int
    paid_orders: int
    invalid_paid_orders: int
    migration_count: int


@dataclass(frozen=True)
class RecoveryReport:
    checked_at: str
    host: str
    backup_file: str
    restore_directory: str
    service_state: str
    checks: BackupChecks
    passed: bool
    scope: str = "仅隔离恢复数据库，不覆盖生产数据库，不验证媒体或真实业务调用"


def parse_checks(value: object) -> BackupChecks:
    if not isinstance(value, dict) or not isinstance(value.get("integrity"), str):
        raise ValueError("备份检查输出格式不正确")
    fields = (
        "foreign_key_errors", "merchant_count", "garment_count", "ledger_count",
        "ledger_mismatches", "paid_orders", "invalid_paid_orders", "migration_count",
    )
    if any(type(value.get(key)) is not int or value[key] < 0 for key in fields):
        raise ValueError("备份检查输出的数量字段不正确")
    return BackupChecks(
        integrity=value["integrity"],
        foreign_key_errors=value["foreign_key_errors"],
        merchant_count=value["merchant_count"],
        garment_count=value["garment_count"],
        ledger_count=value["ledger_count"],
        ledger_mismatches=value["ledger_mismatches"],
        paid_orders=value["paid_orders"],
        invalid_paid_orders=value["invalid_paid_orders"],
        migration_count=value["migration_count"],
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="隔离恢复线上备份，不替换生产数据库")
    parser.add_argument("--host", required=True, help="已配置密钥登录的 SSH 主机")
    parser.add_argument("--backup-file", required=True, help="服务器上的完整 .db.gz 备份路径")
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.@-]*", args.host):
        parser.error("SSH 主机格式不正确")
    backup = PurePosixPath(args.backup_file)
    if (not backup.is_absolute() or ".." in backup.parts
            or backup.parent != PurePosixPath("/var/backups/shanshang")
            or not re.fullmatch(r"shanshang-[A-Za-z0-9_.-]+\.db\.gz", backup.name)):
        parser.error("仅接受 /var/backups/shanshang/ 下的 shanshang-*.db.gz 文件")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    log_path = logs / f"backup-verify-{stamp}.log"
    report_path = logs / f"backup-verify-{stamp}.json"
    # All writes target a new directory; the service and live database stay untouched.
    remote = r"""
set -eu
umask 077
backup_file=__BACKUP_FILE__
test -f "$backup_file"
gzip -t "$backup_file"
restore_dir=$(runuser -u shanshang -- mktemp -d /var/lib/shanshang/backups/restore-drill.XXXXXX)
case "$restore_dir" in
  /var/lib/shanshang/backups/restore-drill.*) ;;
  *) printf 'Unexpected restore directory\n' >&2; exit 1 ;;
esac
printf 'RESTORE_DIR=%s\n' "$restore_dir"
runuser -u shanshang -- sh -c 'umask 077; gzip -dc "$1" > "$2/shanshang.db"' sh "$backup_file" "$restore_dir"
runuser -u shanshang -- sqlite3 -readonly "$restore_dir/shanshang.db" <<'SQL'
SELECT json_object(
 'integrity',(SELECT group_concat(integrity_check) FROM pragma_integrity_check),
 'foreign_key_errors',(SELECT COUNT(*) FROM pragma_foreign_key_check),
 'merchant_count',(SELECT COUNT(*) FROM merchant),
 'garment_count',(SELECT COUNT(*) FROM garment WHERE deleted_at IS NULL),
 'ledger_count',(SELECT COUNT(*) FROM point_ledger),
 'ledger_mismatches',(SELECT COUNT(*) FROM merchant m WHERE m.balance_milli <>
   (SELECT COALESCE(SUM(l.amount_milli),0) FROM point_ledger l WHERE l.merchant_id=m.account_id)),
 'paid_orders',(SELECT COUNT(*) FROM recharge_order WHERE status='paid'),
 'invalid_paid_orders',(SELECT COUNT(*) FROM recharge_order o
   LEFT JOIN point_ledger l ON l.id=o.ledger_id
   WHERE o.status='paid' AND (l.id IS NULL OR o.provider_transaction_id IS NULL
     OR o.paid_at IS NULL OR l.merchant_id<>o.merchant_id OR l.amount_milli<>o.points_milli)),
 'migration_count',(SELECT COUNT(*) FROM schema_migration)
);
SQL
printf 'SERVICE_STATE=%s\n' "$(systemctl is-active shanshang)"
"""
    remote = remote.replace("__BACKUP_FILE__", shlex.quote(str(backup)))
    print(f"日志：{log_path}", flush=True)
    with log_path.open("w", encoding="utf-8") as log:
        log.write(f"host={args.host}\nbackup={backup}\n")
        try:
            result = subprocess.run(
                ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15",
                 args.host, "sh -s"],
                input=remote.encode("utf-8"),
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            log.write(f"执行失败：{error}\n")
            print("恢复检查未完成，详见日志")
            return 1
        output = result.stdout.decode("utf-8", errors="replace")
        log.write(output)
        log.flush()
        if result.returncode:
            print(f"服务器恢复检查失败，退出码：{result.returncode}")
            return 1
        try:
            lines = output.splitlines()
            restore_dir = next(line.removeprefix("RESTORE_DIR=") for line in lines
                               if line.startswith("RESTORE_DIR="))
            service = next(line.removeprefix("SERVICE_STATE=") for line in lines
                           if line.startswith("SERVICE_STATE="))
            checks = parse_checks(json.loads(next(line for line in lines if line.startswith("{"))))
            restored = PurePosixPath(restore_dir)
            if (restored.parent != PurePosixPath("/var/lib/shanshang/backups")
                    or not re.fullmatch(r"restore-drill\.[A-Za-z0-9]+", restored.name)):
                raise ValueError("服务器返回的恢复目录不正确")
        except (ValueError, StopIteration) as error:
            log.write(f"结果解析失败：{error}\n")
            print("恢复结果无法核实，详见日志")
            return 1
        passed = (
            checks.integrity == "ok" and checks.foreign_key_errors == 0
            and checks.ledger_mismatches == 0 and checks.invalid_paid_orders == 0
            and service == "active"
        )
        report = RecoveryReport(
            checked_at=datetime.now().astimezone().isoformat(),
            host=args.host, backup_file=str(backup), restore_directory=restore_dir,
            service_state=service, checks=checks, passed=passed,
        )
        report_path.write_text(
            json.dumps(asdict(report), ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        log.write(f"\nreport={report_path}\npassed={passed}\n")
    print(f"结果：{report_path}")
    print(f"服务器隔离恢复目录：{restore_dir}")
    print("检查通过" if passed else "检查未通过")
    return 0 if passed else 1


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
