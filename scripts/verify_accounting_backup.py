"""Exercise the deployed backup script with synthetic accounting in isolation."""
import argparse
from dataclasses import asdict, dataclass
from datetime import datetime
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
REMOTE = r'''
set -euo pipefail
umask 077
export PATH=/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
release=$(readlink -f /opt/shanshang/current)
cd "$release/server"
exec runuser -u shanshang -- /usr/local/bin/node --experimental-strip-types --input-type=module - <<'JS'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
const release = path.dirname(process.cwd());
const { openDb } = await import(pathToFileURL(path.join(process.cwd(), 'src/db.js')));
const { appendEntry, costMilli } = await import(pathToFileURL(path.join(process.cwd(), 'src/lib/points.js')));
const { applyTransaction } = await import(pathToFileURL(path.join(process.cwd(), 'src/payments/orders.ts')));
const state = () => {
  const result = spawnSync('systemctl', ['is-active', 'shanshang'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'active');
  return result.stdout.trim();
};
const serviceBefore = state();
const directory = fs.mkdtempSync('/var/lib/shanshang/backups/accounting-drill.');
fs.chmodSync(directory, 0o700);
console.log('DRILL_DIR=' + directory);
const sourceFile = path.join(directory, 'source.db');
const backupDirectory = path.join(directory, 'archives');
const backupScript = path.join(release, 'scripts/backup-db.sh');
const digest = value => createHash('sha256').update(value).digest('hex');
const backupScriptSha256 = digest(fs.readFileSync(backupScript));
const db = openDb(sourceFile);
const now = Date.UTC(2026, 10, 2, 18, 0);
const orderNos = [1, 2, 3].map(n => 'SL' + String(n).padStart(30, '0'));
const transaction = orderNo => ({ appid: 'drill-app', mchid: 'drill-merchant', orderNo,
  state: 'SUCCESS', total: 3900, currency: 'CNY', transactionId: 'DRILL-' + orderNo, paidAt: now });
const snapshot = database => ({
  accounts: database.prepare('SELECT * FROM account ORDER BY id').all(),
  merchants: database.prepare('SELECT * FROM merchant ORDER BY account_id').all(),
  orders: database.prepare('SELECT * FROM recharge_order ORDER BY order_no').all(),
  ledger: database.prepare('SELECT * FROM point_ledger ORDER BY id').all(),
});
let expected;
try {
  db.prepare(`INSERT INTO account (id,role,username,password_hash,status,created_at,updated_at)
    VALUES (1,'merchant','isolated-drill','not-a-usable-password-hash','approved',?,?)`).run(now, now);
  db.prepare("INSERT INTO merchant (account_id,brand_name) VALUES (1,'isolated drill')").run();
  const insert = db.prepare(`INSERT INTO recharge_order
    (order_no,merchant_id,package_id,package_name,amount_fen,points_milli,appid,mchid,created_at,expires_at,next_check_at)
    VALUES (?,1,'compute-1h','isolated drill',3900,60000,'drill-app','drill-merchant',?,?,?)`);
  for (const orderNo of orderNos) insert.run(orderNo, now, now + 900000, now + 5000);
  applyTransaction(db, transaction(orderNos[0]), now);
  db.prepare("UPDATE recharge_order SET status='closed' WHERE order_no=?").run(orderNos[1]);
  appendEntry(db, { merchantId: 1, type: 'TRYON_CONSUME', amountMilli: -costMilli(45000, 1),
    durationMs: 45000, now });
  appendEntry(db, { merchantId: 1, type: 'ADMIN_DEDUCT', amountMilli: -2000, note: 'isolated drill', now });
  expected = snapshot(db);
  assert.equal(expected.merchants[0].balance_milli, 57250);
  const result = spawnSync('bash', [backupScript], { encoding: 'utf8', timeout: 60000,
    env: { ...process.env, DB_FILE: sourceFile, BACKUP_DIR: backupDirectory, KEEP_DAYS: '14',
      APP_DIR: path.join(release, 'server') } });
  process.stdout.write(result.stdout || '');
  process.stderr.write(result.stderr || '');
  assert.equal(result.status, 0, 'deployed backup script must finish successfully');
  assert.equal(digest(fs.readFileSync(backupScript)), backupScriptSha256);
  assert.deepEqual(snapshot(db), expected, 'backup must not change source accounting');
  applyTransaction(db, transaction(orderNos[2]), now + 1000);
  assert.equal(db.prepare('SELECT balance_milli FROM merchant WHERE account_id=1').pluck().get(), 117250);
} finally { db.close(); }
const archives = fs.readdirSync(backupDirectory).filter(name => /^shanshang-[0-9-]+\.db\.gz$/.test(name));
assert.equal(archives.length, 1);
const archiveFile = path.join(backupDirectory, archives[0]);
const restoredFile = path.join(directory, 'restored.db');
const archive = fs.readFileSync(archiveFile);
const unpacked = gunzipSync(archive);
fs.writeFileSync(restoredFile, unpacked, { flag: 'wx', mode: 0o600 });
const restored = new Database(restoredFile, { readonly: true, fileMustExist: true });
const sourceSnapshotSha256 = digest(JSON.stringify(expected));
try {
  assert.equal(restored.pragma('integrity_check', { simple: true }), 'ok');
  assert.deepEqual(restored.pragma('foreign_key_check'), []);
  assert.deepEqual(snapshot(restored), expected);
  assert.equal(restored.prepare(`SELECT COUNT(*) FROM merchant m WHERE m.balance_milli<>
    (SELECT COALESCE(SUM(l.amount_milli),0) FROM point_ledger l WHERE l.merchant_id=m.account_id)`).pluck().get(), 0);
  assert.equal(restored.prepare(`SELECT COUNT(*) FROM recharge_order o LEFT JOIN point_ledger l ON l.id=o.ledger_id
    WHERE o.status='paid' AND (l.id IS NULL OR l.merchant_id<>o.merchant_id OR l.amount_milli<>o.points_milli)`).pluck().get(), 0);
} finally { restored.close(); }
const replay = new Database(restoredFile, { fileMustExist: true });
try {
  replay.pragma('foreign_keys = ON');
  applyTransaction(replay, transaction(orderNos[0]), now + 2000);
  assert.deepEqual(snapshot(replay), expected, 'replayed paid transaction must not change accounting');
} finally { replay.close(); }
console.log('REPORT=' + JSON.stringify({ checked_at: new Date().toISOString(), directory, release,
  backup_script_sha256: backupScriptSha256, archive_file: archiveFile, archive_bytes: archive.length,
  restored_database_sha256: digest(unpacked), accounting_snapshot_sha256: sourceSnapshotSha256,
  restored_orders: 3, restored_ledger_entries: 3, restored_balance_milli: 57250, source_balance_milli: 117250,
  service_before: serviceBefore, service_after: state(), passed: true }));
JS
'''


@dataclass(frozen=True)
class AccountingRecoveryReport:
    checked_at: str
    directory: str
    release: str
    backup_script_sha256: str
    archive_file: str
    archive_bytes: int
    restored_database_sha256: str
    accounting_snapshot_sha256: str
    restored_orders: int
    restored_ledger_entries: int
    restored_balance_milli: int
    source_balance_milli: int
    service_before: str
    service_after: str
    passed: bool
    scope: str = "仅合成账本与当前发布Shell备份脚本；不读取生产账本、不访问渠道，不证明异机恢复或应用启动"


def parse_report(raw: object) -> AccountingRecoveryReport:
    if not isinstance(raw, dict):
        raise ValueError("演练报告不是对象")
    text_fields = ("checked_at", "directory", "release", "backup_script_sha256", "archive_file",
                   "restored_database_sha256", "accounting_snapshot_sha256", "service_before", "service_after")
    number_fields = ("archive_bytes", "restored_orders", "restored_ledger_entries",
                     "restored_balance_milli", "source_balance_milli")
    if (any(not isinstance(raw.get(key), str) for key in text_fields)
            or any(type(raw.get(key)) is not int for key in number_fields)
            or raw.get("passed") is not True):
        raise ValueError("演练报告字段不正确")
    directory = raw["directory"]
    if not re.fullmatch(r"/var/lib/shanshang/backups/accounting-drill\.[A-Za-z0-9]+", directory):
        raise ValueError("演练目录不正确")
    if not re.fullmatch(re.escape(directory) + r"/archives/shanshang-[0-9-]+\.db\.gz", raw["archive_file"]):
        raise ValueError("归档位置不正确")
    if not re.fullmatch(r"/opt/shanshang/releases/[A-Za-z0-9_-]+", raw["release"]):
        raise ValueError("发布目录不正确")
    for key in ("backup_script_sha256", "restored_database_sha256", "accounting_snapshot_sha256"):
        if not re.fullmatch(r"[a-f0-9]{64}", raw[key]):
            raise ValueError("报告摘要不正确")
    if (raw["archive_bytes"] <= 0 or raw["restored_orders"] != 3 or raw["restored_ledger_entries"] != 3
            or raw["restored_balance_milli"] != 57250 or raw["source_balance_milli"] != 117250
            or raw["service_before"] != "active" or raw["service_after"] != "active"):
        raise ValueError("演练数量或服务状态不符合预期")
    return AccountingRecoveryReport(**{key: raw[key] for key in (*text_fields, *number_fields, "passed")})


def main() -> int:
    parser = argparse.ArgumentParser(description="在新目录以合成账本验证线上备份脚本，不修改生产账本")
    parser.add_argument("--host", required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.@-]*", args.host):
        parser.error("SSH主机格式不正确")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    log_path = logs / f"accounting-restore-{stamp}.log"
    report_path = logs / f"accounting-restore-{stamp}.json"
    print(f"日志：{log_path}", flush=True)
    with log_path.open("w", encoding="utf-8") as log:
        try:
            result = subprocess.run([
                "ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", args.host, "bash -s",
            ], input=REMOTE.encode("utf-8"), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=100)
        except (OSError, subprocess.TimeoutExpired) as error:
            log.write(f"执行未完成：{error}\n")
            print("演练未完成，不代表服务器进程已停止，请先核对日志和远端进程")
            return 1
        output = result.stdout.decode("utf-8", errors="replace")
        log.write(output)
        log.flush()
        print(output, end="", flush=True)
        if result.returncode:
            print("演练未通过，保留隔离目录供复核")
            return 1
        try:
            line = next(line[7:] for line in output.splitlines() if line.startswith("REPORT="))
            report = parse_report(json.loads(line))
        except (ValueError, StopIteration) as error:
            log.write(f"报告无法核实：{error}\n")
            print("演练报告无法核实，详见日志")
            return 1
        report_path.write_text(json.dumps(asdict(report), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        log.write(f"\nreport={report_path}\n")
    print(f"报告：{report_path}")
    return 0


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
