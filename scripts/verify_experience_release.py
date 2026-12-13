"""只读核验设备体验发布：服务路径、收费配置、数据完整性及公网资源。"""
import argparse
from datetime import datetime
import gzip
import hashlib
import json
import logging
from pathlib import Path
import re
import subprocess
import urllib.request

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("host")
    parser.add_argument("--release", required=True)
    parser.add_argument("--test-device-id", type=int, required=True)
    parser.add_argument("--test-merchant", required=True)
    args = parser.parse_args()
    for value in (args.host, args.release, args.test_merchant):
        if not re.fullmatch(r"[a-zA-Z0-9_.@-]+", value):
            parser.error("主机、版本或商户名称格式无效")
    if args.test_device_id <= 0:
        parser.error("设备ID必须为正整数")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    log = logs / f"release-check-{datetime.now():%Y%m%d-%H%M%S}.log"
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", handlers=[
        logging.FileHandler(log, encoding="utf-8"), logging.StreamHandler()])
    remote = r"""
set -euo pipefail
release='/opt/shanshang/releases/@RELEASE@'
test "$(readlink -f /opt/shanshang/current)" = "$release"
systemctl is-active --quiet shanshang
pid="$(systemctl show shanshang --property=MainPID --value)"
test "$(readlink -f "/proc/$pid/cwd")" = "$release/apps/server"
test "$(sqlite3 /var/lib/shanshang/shanshang.db 'PRAGMA integrity_check')" = ok
test -z "$(sqlite3 /var/lib/shanshang/shanshang.db 'PRAGMA foreign_key_check')"
cd "$release"
node --env-file=/etc/shanshang/server.env --input-type=module <<'JS'
import assert from 'node:assert/strict';
import Database from './server/node_modules/better-sqlite3/lib/index.js';
import { loadConfig } from './server/src/config.js';
import { testAllowed } from './server/src/consumer/testAccess.ts';
const config = loadConfig();
assert.equal(config.consumer.onlineEnabled, false);
assert.equal(config.consumer.characterEnabled, false);
assert.deepEqual(config.consumer.testDeviceIds, [@DEVICE_ID@]);
const db = new Database('/var/lib/shanshang/shanshang.db', {readonly:true});
try {
  const device = db.prepare(`SELECT d.id,d.code,d.status,a.username
    FROM device d JOIN account a ON a.id=d.merchant_id WHERE d.id=?`).get(@DEVICE_ID@);
  assert.equal(device.username, '@MERCHANT@');
  assert.equal(device.status, 'bound');
  assert.equal(testAllowed({config}, device.id), true);
  for (const other of db.prepare('SELECT id FROM device WHERE id<>?').all(device.id))
    assert.equal(testAllowed({config}, other.id), false);
  for (const migration of ['013_device_experience.sql', '014_tryon_reference.sql'])
    assert.equal(db.prepare('SELECT COUNT(*) n FROM schema_migration WHERE name=?').get(migration).n, 1);
  const counts = {};
  for (const table of ['garment','merchant','point_ledger','consumer_order','consumer_test_access'])
    counts[table] = db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n;
  const assigned = db.prepare('SELECT kind,COUNT(*) n FROM device_content WHERE device_id=? GROUP BY kind').all(device.id);
  console.log(JSON.stringify({device,counts,assigned,paidEnabled:false,testDeviceIds:config.consumer.testDeviceIds}));
} finally { db.close(); }
JS
"""
    for key, value in {"@RELEASE@": args.release, "@DEVICE_ID@": str(args.test_device_id),
                       "@MERCHANT@": args.test_merchant}.items():
        remote = remote.replace(key, value)
    result = subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15",
                             args.host, "bash -s"], input=remote.encode("utf-8"), capture_output=True)
    logging.info("服务及只读数据核验：%s", result.stdout.decode("utf-8", errors="replace").strip())
    if result.stderr:
        logging.info("远端诊断：%s", result.stderr.decode("utf-8", errors="replace").strip())
    result.check_returncode()
    base = f"http://{args.host.rsplit('@', 1)[-1]}"
    for site, prefix in (("admin", "/sl/admin/"), ("device", "/mc/")):
        dist = ROOT / f"apps/{site}/dist"
        resources = [dist / "index.html", *sorted((dist / "assets").glob("*.js")),
                     *sorted((dist / "assets").glob("*.css"))]
        if site == "device":
            resources.extend(sorted((dist / "head-runtime").iterdir()))
        for local in resources:
            if not local.is_file():
                continue
            relative = local.relative_to(dist).as_posix()
            url = base + prefix + ("" if relative == "index.html" else relative)
            with urllib.request.urlopen(url, timeout=45) as response:
                body, mime = response.read(), response.headers.get_content_type()
            if hashlib.sha256(body).digest() != hashlib.sha256(local.read_bytes()).digest():
                raise RuntimeError(f"公网资源内容不同：{relative}")
            if local.suffix == ".js" and mime not in ("application/javascript", "text/javascript"):
                raise RuntimeError(f"脚本MIME错误：{relative}: {mime}")
            if local.suffix == ".wasm" and mime != "application/wasm":
                raise RuntimeError(f"WASM MIME错误：{relative}: {mime}")
        logging.info("PASS %s 首页及%d个构建资源SHA256/MIME一致", site, len(resources) - 1)
    model = ROOT / "apps/device/dist/head-runtime/selfie_multiclass.tflite"
    request = urllib.request.Request(base + "/mc/head-runtime/selfie_multiclass.tflite",
                                     headers={"Accept-Encoding": "gzip"})
    with urllib.request.urlopen(request, timeout=45) as response:
        if response.headers.get("Content-Encoding") != "gzip":
            raise RuntimeError("模型未启用gzip传输")
        if gzip.decompress(response.read()) != model.read_bytes():
            raise RuntimeError("gzip模型内容不同")
    logging.info("PASS 模型gzip传输与原文件内容一致")
    with urllib.request.urlopen(base + "/sl/api/health", timeout=20) as response:
        if json.load(response).get("ok") is not True:
            raise RuntimeError("公网API健康检查失败")
    with urllib.request.urlopen(base + "/mc/download/", timeout=20) as response:
        html = response.read().decode("utf-8")
    installers = re.findall(r'''href=["']([^"']+\.exe)["']''', html)
    if not installers:
        raise RuntimeError("下载页没有安装包入口")
    for installer in installers:
        url = urllib.request.urljoin(base + "/mc/download/", installer)
        if urllib.request.urlsplit(url).hostname != urllib.request.urlsplit(base).hostname:
            raise RuntimeError("安装包指向其他主机")
        with urllib.request.urlopen(urllib.request.Request(url, method="HEAD"), timeout=20) as response:
            if int(response.headers.get("Content-Length", "0")) <= 1024:
                raise RuntimeError("安装包为空或返回网页")
    logging.info("PASS 下载页及%d个安装包入口；没有运行安装程序", len(installers))
    logging.info("核验结束；未启动试穿、未收款、未创建生产订单或测试记录。日志 %s", log)


if __name__ == "__main__":
    main()
