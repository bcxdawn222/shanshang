"""只读读取线上设备性能白名单，不启动生成，不输出令牌。"""
import argparse
from datetime import datetime
import ipaddress
import json
import logging
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("host")
    parser.add_argument("--bind-address", type=ipaddress.ip_address)
    parser.add_argument("--failures", action="store_true", help="附加最近两小时的固定摄像头/试穿错误代码")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9_.@-]+", args.host):
        parser.error("Invalid SSH host")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    log = logs / f"device-performance-{datetime.now():%Y%m%d-%H%M%S}.log"
    logging.basicConfig(level=logging.INFO, handlers=[
        logging.FileHandler(log, encoding="utf-8"), logging.StreamHandler()])
    remote = r"""
set -euo pipefail
cd /opt/shanshang/current
node --input-type=module <<'JS'
import Database from './server/node_modules/better-sqlite3/lib/index.js';
import { devicePerformanceView } from './server/src/lib/devicePerformance.ts';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
const db=new Database('/var/lib/shanshang/shanshang.db',{readonly:true});
try {
  const rows=db.prepare(`SELECT d.id,d.code,d.name,d.status,d.last_seen_at,
    p.snapshot runtime_json,p.received_at runtime_at,p.last_issue_snapshot last_issue_json,p.last_issue_at
    FROM device d LEFT JOIN device_performance p ON p.device_id=d.id ORDER BY d.id`).all();
  const failures=[];
  const logSources=[];
  if(INCLUDE_FAILURES) {
    const journal=execFileSync('journalctl',['-u','shanshang','--since','-2 hours','--no-pager','-o','cat'],
      {encoding:'utf8',maxBuffer:32*1024*1024});
    const logs=[journal];
    logSources.push('journalctl');
    for(const file of ['/var/log/shanshang/server.jsonl','/var/lib/shanshang/logs/server.jsonl']) {
      if(!existsSync(file)) continue;
      logSources.push(file);
      logs.push(execFileSync('tail',['-n','20000',file],{encoding:'utf8',maxBuffer:32*1024*1024}));
    }
    for(const line of logs.join('\n').split('\n')) {
      let entry;
      try {entry=JSON.parse(line);} catch {continue;}
      if(entry?.msg!=='device tryon failed'||typeof entry.diagnostic!=='object'||!entry.diagnostic) continue;
      if(typeof entry.time!=='number'||entry.time<Date.now()-2*60*60*1000) continue;
      const diagnostic={};
      for(const key of ['reason','occurredAt','errorCode','reasonCode','failureStage','rtcErrorCode','httpStatus','businessCode']) {
        if(typeof entry.diagnostic[key]==='string'||typeof entry.diagnostic[key]==='number') diagnostic[key]=entry.diagnostic[key];
      }
      failures.push({at:entry.time,deviceId:entry.deviceId,diagnostic});
    }
  }
  console.log(JSON.stringify({release:process.cwd(),checkedAt:Date.now(),logSources,failures:failures.slice(-30),devices:rows.map(row=>({
    id:row.id,code:row.code,name:row.name,status:row.status,lastSeenAt:row.last_seen_at,
    performance:devicePerformanceView(row,Date.now())}))},null,2));
} finally {db.close();}
JS
"""
    remote = remote.replace("INCLUDE_FAILURES", "true" if args.failures else "false")
    command = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15"]
    if args.bind_address:
        command.extend(["-o", f"BindAddress={args.bind_address}"])
    result = subprocess.run([*command, args.host, "bash -s"],
                            input=remote.encode("utf-8"), capture_output=True, check=True)
    report = json.loads(result.stdout)
    logging.info("只读设备报告：\n%s", json.dumps(report, ensure_ascii=False, indent=2))
    logging.info("EXIT: %s；日志：%s", result.returncode, log)


if __name__ == "__main__":
    main()
