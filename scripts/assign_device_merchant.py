"""按精确设备码指定展示商户；默认只读，执行前在线备份并记录审计。"""
import argparse
from datetime import datetime
import ipaddress
import json
import logging
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
REMOTE = r"""
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const release=fs.realpathSync('/opt/shanshang/current');
const require=createRequire(path.join(release,'server/package.json'));
const Database=require('better-sqlite3');
const db=new Database('/var/lib/shanshang/shanshang.db',{readonly:!options.apply,fileMustExist:true,timeout:10000});
try {
  const device=db.prepare('SELECT id,code,status,merchant_id FROM device WHERE code=?').get(options.code);
  const merchant=db.prepare(`SELECT a.id,a.status,m.balance_milli FROM account a
    JOIN merchant m ON m.account_id=a.id WHERE a.username=? AND a.role='merchant'`).get(options.merchant);
  if(!device||!merchant) throw Error('Device or merchant not found');
  if(device.status!=='bound'||merchant.status!=='approved') throw Error('Expected bound device and approved merchant');
  if(device.merchant_id!==null&&device.merchant_id!==merchant.id)
    throw Error('Device already belongs to a different merchant; no changes made');
  if(options.apply&&device.merchant_id!==merchant.id) {
    const {writeAudit}=await import(pathToFileURL(path.join(release,'server/src/lib/audit.js')).href);
    db.transaction(()=>{
      const result=db.prepare('UPDATE device SET merchant_id=? WHERE id=? AND merchant_id IS NULL AND status=?')
        .run(merchant.id,device.id,'bound');
      if(result.changes!==1) throw Error('Device state changed; no changes made');
      writeAudit(db,{action:'device.update',targetType:'device',targetId:device.id,
        detail:{merchantId:merchant.id,previousMerchantId:null,source:'maintenance',
          note:'按用户要求将现有已绑定设备的服装归属设为demo；未核实现场硬件'},
        now:Date.now()});
    })();
  }
  const {getPointsConfig}=await import(pathToFileURL(path.join(release,'server/src/lib/points.js')).href);
  const current=db.prepare(`SELECT d.id,d.code,d.status,d.name,d.shell_code AS shellCode,
    d.merchant_id AS merchantId,a.username AS merchantAccount
    FROM device d LEFT JOIN account a ON a.id=d.merchant_id WHERE d.id=?`).get(device.id);
  const garments=db.prepare(`SELECT status,placement,COUNT(*) AS count FROM garment
    WHERE merchant_id=? AND deleted_at IS NULL GROUP BY status,placement`).all(merchant.id);
  const threshold=getPointsConfig(db).hideThreshold;
  const visible=merchant.balance_milli<threshold*1000?0:db.prepare(`SELECT COUNT(*) AS count FROM garment
    WHERE merchant_id=? AND deleted_at IS NULL AND status='ready'
      AND placement='display' AND available_at<=?`).get(merchant.id,Date.now()).count;
  console.log(JSON.stringify({applied:options.apply,device:current,merchantBalance:merchant.balance_milli/1000,
    hideThreshold:threshold,garments,visibleGarments:visible}));
} finally { db.close(); }
"""


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", required=True)
    parser.add_argument("--bind-address", type=ipaddress.ip_address)
    parser.add_argument("--device-code", required=True)
    parser.add_argument("--merchant", required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_.@-]+", args.host):
        parser.error("SSH 主机格式错误")
    if not re.fullmatch(r"[A-Z0-9]{8}", args.device_code):
        parser.error("设备码格式错误")
    if not re.fullmatch(r"[A-Za-z0-9_-]{3,32}", args.merchant):
        parser.error("商户账号格式错误")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    log_path = logs / f"device-merchant-{datetime.now():%Y%m%d-%H%M%S}.log"
    logging.basicConfig(level=logging.INFO, handlers=[
        logging.FileHandler(log_path, encoding="utf-8"), logging.StreamHandler(),
    ])
    network = ["-o", f"BindAddress={args.bind_address}"] if args.bind_address else []
    ssh = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", *network, args.host]
    if args.apply:
        backup = subprocess.run([*ssh, "runuser -u shanshang -- bash /opt/shanshang/current/scripts/backup-db.sh"],
                                capture_output=True, timeout=90, check=True)
        logging.info("备份：%s", backup.stdout.decode("utf-8", errors="replace").strip())
    options = json.dumps({"code": args.device_code, "merchant": args.merchant, "apply": args.apply})
    result = subprocess.run([*ssh, "runuser -u shanshang -- node --input-type=module"],
                            input=(f"const options={options};\n" + REMOTE).encode(),
                            capture_output=True, timeout=45)
    logging.info("%s", result.stdout.decode("utf-8", errors="replace").strip())
    if result.stderr:
        logging.error("%s", result.stderr.decode("utf-8", errors="replace").strip())
    result.check_returncode()
    logging.info("完整日志：%s", log_path)


if __name__ == "__main__":
    main()
