"""只读检查线上 demo 服装、绑定与图片，在隔离副本验证真实设备列表接口。"""
import argparse
from datetime import datetime
import ipaddress
import logging
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
REMOTE = r"""
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const release=fs.realpathSync('/opt/shanshang/current');
const require=createRequire(path.join(release,'server/package.json'));
const Database=require('better-sqlite3');
const source=new Database('/var/lib/shanshang/shanshang.db',{readonly:true,fileMustExist:true});
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'shanshang-demo-audit-'));
fs.chmodSync(directory,0o700);
let db;
try {
  const filename=path.join(directory,'isolated.db');
  await source.backup(filename);
  db=new Database(filename,{fileMustExist:true});
} finally { source.close(); }
let app;
try {
  const load=relative=>import(pathToFileURL(path.join(release,'server/src',relative)).href);
  const {buildApp}=await load('app.js');
  const {loadConfig}=await load('config.js');
  const {getPointsConfig}=await load('lib/points.js');
  const {sha256}=await load('lib/tokens.js');
  const merchant=db.prepare(`SELECT a.id,a.status,m.balance_milli FROM account a JOIN merchant m
    ON m.account_id=a.id WHERE a.username='demo' AND a.role='merchant'`).get();
  assert.ok(merchant,'demo商户不存在');
  const devices=db.prepare(`SELECT id,code,status,shell_code AS shellCode FROM device
    WHERE merchant_id=? AND status='bound'`).all(merchant.id);
  assert.ok(devices.length,'没有绑定demo的已启用设备');
  const token='isolated-demo-audit-device-token';
  // 只替换隔离副本的凭证，线上原始设备身份不受影响。
  db.prepare('UPDATE device SET secret_hash=? WHERE id=?').run(sha256(token),devices[0].id);
  const config=loadConfig({DATA_DIR:'/var/lib/shanshang'});
  let upstreamCalls=0;
  app=await buildApp({db,config,fetchImpl:async()=>{
    upstreamCalls++; throw Error('核查不允许访问付费上游');
  }});
  const response=await app.inject({method:'GET',url:'/api/device/garments',
    headers:{authorization:`Bearer ${token}`}});
  assert.equal(response.statusCode,200,response.body);
  const items=response.json().items;
  assert.ok(items.every(item=>item.merchantId===merchant.id),'混入其他商户服装');
  const rows=db.prepare(`SELECT id,title,gender,status,placement,image_key,xmax_url FROM garment
    WHERE merchant_id=? AND deleted_at IS NULL ORDER BY id`).all(merchant.id);
  const media=[];
  for(const row of rows) {
    const image=await app.inject({method:'GET',url:`/api/media/${row.image_key}`});
    media.push({id:row.id,title:row.title,gender:row.gender,status:row.status,
      placement:row.placement,mediaStatus:image.statusCode,bytes:image.rawPayload.length,
      contentType:image.headers['content-type'],xmaxPreUploaded:Boolean(row.xmax_url)});
    assert.equal(image.statusCode,200,`服装${row.id}图片不能读取`);
  }
  const healthResponse=await fetch('http://127.0.0.1:8300/api/health');
  assert.equal(healthResponse.status,200);
  const health=await healthResponse.json();
  const points=getPointsConfig(db);
  assert.equal(upstreamCalls,0);
  console.log('REPORT='+JSON.stringify({checkedAt:new Date().toISOString(),release,
    merchant:{id:merchant.id,username:'demo',status:merchant.status,balance:merchant.balance_milli/1000},
    devices,hideThreshold:points.hideThreshold,pointsPerMinute:points.pointsPerMinute,
    deviceApiStatus:response.statusCode,visibleCount:items.length,items,media,
    xmaxKeyConfigured:health.xmaxKeyConfigured,upstreamCalls,productionDatabaseChanged:false}));
} finally {
  if(app) await app.close();
  db.close();
  fs.rmSync(directory,{recursive:true,force:true});
}
"""


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", required=True)
    parser.add_argument("--bind-address", type=ipaddress.ip_address)
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_.@-]+", args.host):
        parser.error("SSH 主机格式错误")
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    log_path = logs / f"demo-tryon-audit-{stamp}.log"
    logging.basicConfig(level=logging.INFO, handlers=[
        logging.FileHandler(log_path, encoding="utf-8"), logging.StreamHandler(),
    ])
    network = ["-o", f"BindAddress={args.bind_address}"] if args.bind_address else []
    result = subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15",
                             *network, args.host, "runuser -u shanshang -- node --input-type=module"],
                            input=REMOTE.encode(), capture_output=True, timeout=60)
    output = result.stdout.decode("utf-8", errors="replace").strip()
    logging.info("%s", output)
    if result.stderr:
        logging.error("%s", result.stderr.decode("utf-8", errors="replace").strip())
    result.check_returncode()
    report = next(line.removeprefix("REPORT=") for line in output.splitlines() if line.startswith("REPORT="))
    report_path = logs / f"demo-tryon-audit-{stamp}.json"
    report_path.write_text(report + "\n", encoding="utf-8")
    logging.info("核查数据：%s", report_path)
    logging.info("完整日志：%s", log_path)


if __name__ == "__main__":
    main()
