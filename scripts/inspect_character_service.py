"""只读检查线上角色会话、接口状态及脱敏配置，不启动生成。"""
import argparse
from datetime import datetime
import ipaddress
import logging
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("host")
    parser.add_argument("--bind-address", type=ipaddress.ip_address)
    parser.add_argument("--probe-key", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9_.@-]+", args.host):
        parser.error("主机格式无效")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    log = logs / f"character-service-{datetime.now():%Y%m%d-%H%M%S}.log"
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", handlers=[
        logging.FileHandler(log, encoding="utf-8"), logging.StreamHandler()])
    remote = r"""
set -euo pipefail
cd /opt/shanshang/current
node --env-file=/etc/shanshang/server.env --input-type=module <<'JS'
import fs from 'node:fs';
import path from 'node:path';
import Database from './server/node_modules/better-sqlite3/lib/index.js';
import {loadConfig} from './server/src/config.js';
const config=loadConfig();
const db=new Database(config.dbFile,{readonly:true});
try {
 const tests=db.prepare(`SELECT id,device_id,title_snapshot,model_snapshot,state,created_at,
 prepare_deadline_at,started_at,deadline_at,ended_at,end_reason FROM consumer_test_access
 WHERE kind='character' ORDER BY id DESC LIMIT 25`).all();
 const paid=db.prepare(`SELECT s.id,o.device_id,o.title_snapshot,o.model_snapshot,o.payment_status,
 o.fulfillment_status,s.state,s.created_at,s.started_at,s.deadline_at,s.ended_at,s.end_reason
 FROM character_session s JOIN consumer_order o ON o.order_no=s.order_no ORDER BY s.id DESC LIMIT 20`).all();
 const performance=db.prepare(`SELECT d.id,d.code,d.name,d.last_seen_at,p.snapshot,p.received_at
 ,p.last_issue_snapshot,p.last_issue_at
 FROM device d LEFT JOIN device_performance p ON p.device_id=d.id WHERE d.status='bound'`).all();
 const recordings=db.prepare(`SELECT id,device_id,session_id,test_access_id,byte_size,
 created_at,expires_at,purged_at FROM character_recording ORDER BY id DESC LIMIT 20`).all();
 let keyProbe=null;
 if(PROBE_KEY) {
   const {issueTemporaryKey}=await import('./server/src/lib/xmax.js');
   const key=await issueTemporaryKey({config:{...config,xmax:{...config.xmax,keyExpireSeconds:60,keyPointsLimit:1}},fetchImpl:fetch});
   keyProbe={boundary:'deployed issueTemporaryKey',keyType:typeof key.temporaryApiKey,
     expireTimestampType:typeof key.expireTimestamp,expireTimestamp:key.expireTimestamp,
     expireTimestampIsNull:key.expireTimestamp===null};
 }
 const logfile=path.resolve(process.env.LOG_DIR||path.join(config.dataDir,'logs'),'server.jsonl');
 const requests=new Map(), responses=[], errors=[], cameraFailures=[];
 if(fs.existsSync(logfile)) {
   const fd=fs.openSync(logfile,'r'), size=fs.fstatSync(fd).size;
   const length=Math.min(size,3000000), buffer=Buffer.alloc(length);
   fs.readSync(fd,buffer,0,length,size-length);fs.closeSync(fd);
   for(const line of buffer.toString('utf8').split('\n')) {
     let value;try{value=JSON.parse(line);}catch{continue;}
     const url=value.req?.url;
     if(typeof url==='string'&&/^\/api\/device\/(?:character-sessions|consumer-test-access|xmax|tryon\/error)/.test(url))
       requests.set(value.reqId,{url:url.split('?')[0],method:value.req.method,time:value.time});
     if(value.res&&requests.has(value.reqId)) {
       responses.push({...requests.get(value.reqId),status:value.res.statusCode,elapsedMs:value.responseTime});
       requests.delete(value.reqId);
     }
     if(value.level>=50)errors.push({time:value.time,name:value.err?.type,code:value.err?.code});
     if(value.msg==='device tryon failed') {
       const diagnostic={};
       for(const key of ['reason','errorCode','reasonCode','failureStage','rtcErrorCode','httpStatus','businessCode','serverCloseReason']) {
         const code=value.diagnostic?.[key];
         if(typeof code==='string'&&/^[A-Za-z0-9_.:-]{1,80}$/.test(code))diagnostic[key]=code;
       }
       cameraFailures.push({time:value.time,occurredAt:Number.isSafeInteger(value.diagnostic?.occurredAt)
         ?value.diagnostic.occurredAt:null,deviceId:value.deviceId,diagnostic});
     }
   }
 }
 const recordingRequests=[],publicErrors=[];
 const accessLog='/var/log/nginx/access.log';
 if(fs.existsSync(accessLog)) {
   const fd=fs.openSync(accessLog,'r'),size=fs.fstatSync(fd).size;
   const length=Math.min(size,3000000),buffer=Buffer.alloc(length);
   fs.readSync(fd,buffer,0,length,size-length);fs.closeSync(fd);
   for(const line of buffer.toString('utf8').split('\n')) {
     const match=line.match(/\[([^\]]+)\] "POST (\/(?:sl\/)?api\/device\/(?:consumer-test-access|character-sessions)\/\d+\/recording) HTTP\/[^"]+" (\d{3}) /);
     if(match)recordingRequests.push({time:match[1],path:match[2],status:Number(match[3])});
     const asset=line.match(/\[([^\]]+)\] "GET (\/(?:mc|sl\/admin)\/(?:assets\/[A-Za-z0-9_.-]+\.(?:js|css)|index\.html)?) HTTP\/[^\"]+" (5\d\d) /);
     if(asset)publicErrors.push({time:asset[1],path:asset[2],status:Number(asset[3])});
   }
 }
 console.log(JSON.stringify({checkedAt:Date.now(),release:process.cwd(),
 config:{model:config.consumer.characterModel,apiBase:config.xmax.apiBase,
 keyConfigured:Boolean(config.xmax.apiKey),keyExpireSeconds:config.xmax.keyExpireSeconds,
 keyPointsLimit:config.xmax.keyPointsLimit,publicBaseUrl:config.publicBaseUrl,
 characterEnabled:config.consumer.characterEnabled,testDeviceIds:config.consumer.testDeviceIds},
 tests,paid,performance,recordings,recordingRequests:recordingRequests.slice(-30),publicErrors:publicErrors.slice(-30),
 cameraFailures:cameraFailures.slice(-25),
 requests:responses.slice(-100),serverErrors:errors.slice(-15),
 keyProbe,generationSessionsStarted:0},null,2));
}finally{db.close();}
JS
"""
    remote = remote.replace("PROBE_KEY", "true" if args.probe_key else "false")
    network = ["-b", str(args.bind_address)] if args.bind_address else []
    result = subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15",
                             *network, args.host, "bash -s"], input=remote.encode("utf-8"),
                            capture_output=True, timeout=45)
    logging.info("%s", result.stdout.decode("utf-8", errors="replace"))
    if result.stderr:
        logging.info("%s", result.stderr.decode("utf-8", errors="replace"))
    result.check_returncode()
    logging.info("EXIT: 0；日志：%s", log)


if __name__ == "__main__":
    main()
