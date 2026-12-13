"""只读查询已配置 Xmax 账户余额，不创建试穿会话或输出密钥。"""
import argparse
from datetime import datetime
import ipaddress
import logging
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
REMOTE = r"""
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const release=fs.realpathSync('/opt/shanshang/current');
const {loadConfig}=await import(pathToFileURL(path.join(release,'server/src/config.js')).href);
const {xmax}=loadConfig();
if(!xmax.apiKey||!xmax.apiBase) throw Error('Xmax未配置');
const response=await fetch(xmax.apiBase+'/balance',{headers:{'X-Api-Key':xmax.apiKey,Accept:'application/json'},
  signal:AbortSignal.timeout(15000)});
const payload=await response.json();
const clean=value=>typeof value==='string'?value.replace(/(?:uk|tk)-[A-Za-z0-9_-]+/g,'[REDACTED]').slice(0,300):null;
console.log(JSON.stringify({checkedAt:new Date().toISOString(),apiOrigin:new URL(xmax.apiBase).origin,
  httpStatus:response.status,businessCode:payload?.code,currentBalance:payload?.data?.currentBalance??null,
  message:clean(payload?.message??payload?.msg),temporaryKeyLimit:xmax.keyPointsLimit,
  realtimeSessionCreated:false}));
"""


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", required=True)
    parser.add_argument("--bind-address", type=ipaddress.ip_address)
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_.@-]+", args.host):
        parser.error("SSH主机格式错误")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    log_path = logs / f"xmax-balance-{datetime.now():%Y%m%d-%H%M%S}.log"
    logging.basicConfig(level=logging.INFO, handlers=[
        logging.FileHandler(log_path, encoding="utf-8"), logging.StreamHandler(),
    ])
    network = ["-o", f"BindAddress={args.bind_address}"] if args.bind_address else []
    result = subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15",
                             *network, args.host,
                             "node --env-file=/etc/shanshang/server.env --input-type=module"],
                            input=REMOTE.encode(), capture_output=True, timeout=35)
    logging.info("%s", result.stdout.decode("utf-8", errors="replace").strip())
    if result.stderr:
        logging.error("%s", result.stderr.decode("utf-8", errors="replace").strip())
    result.check_returncode()
    logging.info("完整日志：%s", log_path)


if __name__ == "__main__":
    main()
