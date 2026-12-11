"""按用户授权增加商户积分，使用现有账本与审计，并按操作号避免重复入账。"""
import argparse
from dataclasses import asdict, dataclass
from datetime import datetime
from decimal import Decimal
import ipaddress
import json
import logging
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
REMOTE = r"""
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const release=fs.realpathSync('/opt/shanshang/current');
const require=createRequire(path.join(release,'server/package.json'));
const Database=require('better-sqlite3');
const db=new Database('/var/lib/shanshang/shanshang.db',
  {readonly:!options.apply,fileMustExist:true,timeout:10000});
try {
  const {appendEntry}=await import(pathToFileURL(path.join(release,'server/src/lib/points.js')).href);
  const {writeAudit}=await import(pathToFileURL(path.join(release,'server/src/lib/audit.js')).href);
  const merchant=db.prepare(`SELECT a.id,a.status,m.balance_milli FROM account a
    JOIN merchant m ON m.account_id=a.id WHERE a.username=? AND a.role='merchant'`).get(options.merchant);
  assert.ok(merchant&&merchant.status==='approved','商户不存在或未审核通过');
  const actor=db.prepare("SELECT id FROM account WHERE role='admin' AND status<>'disabled' ORDER BY id LIMIT 1").get();
  assert.ok(actor,'没有可记录操作的管理员');
  const note=`按用户明确要求增加${options.amountMilli/1000}积分；操作号=${options.operationId}`;
  const reconcile=()=>db.prepare(`SELECT m.balance_milli AS balance,
    (SELECT COALESCE(SUM(amount_milli),0) FROM point_ledger WHERE merchant_id=m.account_id) AS ledger
    FROM merchant m WHERE account_id=?`).get(merchant.id);
  const execute=()=>{
    const before=reconcile();
    assert.equal(before.balance,before.ledger,'原余额与流水不一致，停止操作');
    let entry=db.prepare(`SELECT id,amount_milli,type FROM point_ledger WHERE merchant_id=? AND note=?`)
      .get(merchant.id,note);
    if(entry) {
      assert.equal(entry.type,'ADMIN_ADD');
      assert.equal(entry.amount_milli,options.amountMilli);
    } else if(options.apply) {
      const now=Date.now();
      appendEntry(db,{merchantId:merchant.id,type:'ADMIN_ADD',amountMilli:options.amountMilli,
        note,actorId:actor.id,now});
      entry=db.prepare('SELECT id,amount_milli,type FROM point_ledger WHERE id=last_insert_rowid()').get();
      writeAudit(db,{actorId:actor.id,action:'points.add',targetType:'merchant',targetId:merchant.id,
        detail:{amount:options.amountMilli/1000,note,source:'maintenance',operationId:options.operationId},now});
    }
    const after=reconcile();
    assert.equal(after.balance,after.ledger,'入账后余额与流水不一致');
    return {applied:options.apply,merchant:options.merchant,merchantId:merchant.id,
      balanceBefore:before.balance/1000,balanceAfter:after.balance/1000,
      addedThisRun:(after.balance-before.balance)/1000,ledgerId:entry?.id??null,
      operationId:options.operationId,reconciled:true};
  };
  console.log(JSON.stringify(options.apply?db.transaction(execute).immediate():execute()));
} finally { db.close(); }
"""


@dataclass(frozen=True)
class GrantOptions:
    merchant: str
    amountMilli: int
    operationId: str
    apply: bool


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", required=True)
    parser.add_argument("--bind-address", type=ipaddress.ip_address)
    parser.add_argument("--merchant", required=True)
    parser.add_argument("--amount", required=True, type=Decimal)
    parser.add_argument("--operation-id", required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_.@-]+", args.host):
        parser.error("SSH 主机格式错误")
    if not re.fullmatch(r"[A-Za-z0-9_]{3,32}", args.merchant):
        parser.error("商户账号格式错误")
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,80}", args.operation_id):
        parser.error("操作号格式错误")
    if not args.amount.is_finite() or not Decimal("0.01") <= args.amount <= 1_000_000:
        parser.error("积分数量超出范围")
    milli = args.amount * 1000
    if milli != milli.to_integral_value():
        parser.error("积分最多三位小数")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    log_path = logs / f"merchant-points-{datetime.now():%Y%m%d-%H%M%S}.log"
    logging.basicConfig(level=logging.INFO, handlers=[
        logging.FileHandler(log_path, encoding="utf-8"), logging.StreamHandler(),
    ])
    network = ["-o", f"BindAddress={args.bind_address}"] if args.bind_address else []
    ssh = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", *network, args.host]
    if args.apply:
        backup = subprocess.run([*ssh, "runuser -u shanshang -- bash /opt/shanshang/current/scripts/backup-db.sh"],
                                capture_output=True, timeout=90, check=True)
        logging.info("操作前备份：%s", backup.stdout.decode("utf-8", errors="replace").strip())
    options = GrantOptions(args.merchant, int(milli), args.operation_id, args.apply)
    result = subprocess.run([*ssh, "runuser -u shanshang -- node --input-type=module"],
                            input=(f"const options={json.dumps(asdict(options))};\n" + REMOTE).encode(),
                            capture_output=True, timeout=45)
    logging.info("%s", result.stdout.decode("utf-8", errors="replace").strip())
    if result.stderr:
        logging.error("%s", result.stderr.decode("utf-8", errors="replace").strip())
    result.check_returncode()
    logging.info("完整日志：%s", log_path)


if __name__ == "__main__":
    main()
