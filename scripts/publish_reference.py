"""Publish the reviewed reference UI and its server changes with a database backup."""
import argparse
from datetime import datetime
import hashlib
import json
import ipaddress
import logging
from pathlib import Path
import re
import subprocess
import tarfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
SERVER_FILES = [
    "app.js", "server.js", "lib/garments.js", "lib/stats.js",
    "routes/merchantGarments.js", "routes/merchantRedeem.js", "routes/deviceSnapshots.js",
    "routes/snapshotPage.js", "routes/deviceEvents.js", "routes/merchantStats.js",
    "routes/merchantCoupons.ts", "merchandising/catalog.ts", "merchandising/coupons.ts",
    "merchandising/analytics.ts", "migrations/009_merchandising.sql",
]
IDENTITY_SERVER_FILES = [
    "routes/admin.js", "routes/device.js", "routes/deviceSnapshots.js", "routes/deviceEvents.js",
    "lib/garments.js", "lib/ads.js", "lib/points.js", "lib/stats.js",
    "migrations/010_device_identity_scope.sql",
]
INSPECT = r"""
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
const release=fs.realpathSync('/opt/shanshang/current');
const files={};
function visit(dir) {
  for (const name of fs.readdirSync(dir)) {
    const file=path.join(dir,name);
    if(fs.statSync(file).isDirectory()) visit(file);
    else files[path.relative(path.join(release,'server'),file).split(path.sep).join('/')]={
      sha256:createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
      content:file.endsWith('.js')||file.endsWith('.ts') ? fs.readFileSync(file,'utf8'):null,
    };
  }
}
visit(path.join(release,'server/src'));
for(const name of ['package.json','package-lock.json']) files[name]={
  sha256:createHash('sha256').update(fs.readFileSync(path.join(release,'server',name))).digest('hex'),content:null};
console.log(JSON.stringify({release,files}));
"""
DATABASE_CHECK = r"""
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const release=fs.realpathSync('/opt/shanshang/current');
const require=createRequire(path.join(release,'server/package.json'));
const Database=require('better-sqlite3');
const db=new Database('/var/lib/shanshang/shanshang.db',{readonly:true,fileMustExist:true});
const counts={};
const eventColumns=['id','device_id','session_id','seq','type','ts','day','merchant_id',
  'garment_id','garment_ids','snapshot_id','duration_ms','question_key','counted','created_at'];
const digest=createHash('sha256');
for(const row of db.prepare(`SELECT ${eventColumns.join(',')} FROM event ORDER BY id`).iterate())
  digest.update(JSON.stringify(row)+'\n');
for(const row of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all())
  counts[row.name]=db.prepare(`SELECT COUNT(*) n FROM "${row.name}"`).get().n;
const integrity=db.pragma('integrity_check',{simple:true});
const foreignKeys=db.pragma('foreign_key_check');
const migration=db.prepare("SELECT name FROM schema_migration WHERE name='009_merchandising.sql'").get()?.name || null;
const lastEventId=db.prepare('SELECT MAX(id) id FROM event').get().id || 0;
const eventDigest=digest.digest('hex');
if(integrity!=='ok'||foreignKeys.length) throw Error('Database integrity or foreign keys failed');
console.log(JSON.stringify({counts,eventDigest,lastEventId,integrity,foreignKeys,migration}));
db.close();
"""


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["inspect", "publish"])
    parser.add_argument("host")
    parser.add_argument("--expected-release", required=True)
    parser.add_argument("--profile", choices=["reference-ui", "device-identity"], default="reference-ui")
    parser.add_argument("--bind-address", type=ipaddress.ip_address)
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_.@-]+", args.host):
        parser.error("Invalid SSH host")
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", args.expected_release):
        parser.error("Invalid release")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    version = datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + args.profile
    server_files = IDENTITY_SERVER_FILES if args.profile == "device-identity" else SERVER_FILES
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s",
                        handlers=[logging.FileHandler(logs / f"publish-reference-{version}.log", encoding="utf-8"),
                                  logging.StreamHandler()])
    network_options = ["-o", f"BindAddress={args.bind_address}"] if args.bind_address else []
    ssh = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", *network_options, args.host]
    result = subprocess.run([*ssh, "node --input-type=module"], input=INSPECT.encode(),
                            capture_output=True, check=True)
    baseline = json.loads(result.stdout)
    expected = f"/opt/shanshang/releases/{args.expected_release}"
    if baseline["release"] != expected:
        raise RuntimeError(f"Unexpected current release: {baseline['release']}")
    directory = logs / f"reference-baseline-{args.expected_release}"
    directory.mkdir(exist_ok=True)
    different = []
    for name, info in baseline["files"].items():
        local = ROOT / "apps/server" / name
        if not local.is_file() or hashlib.sha256(local.read_bytes()).hexdigest() != info["sha256"]:
            different.append(name)
            if info["content"] is not None:
                snapshot = directory / name
                snapshot.parent.mkdir(parents=True, exist_ok=True)
                snapshot.write_text(info["content"], encoding="utf-8")
    logging.info("Existing server differences: %s", different)
    logging.info("Baseline snapshots: %s", directory)
    outside = set(different) - {f"src/{name}" for name in server_files}
    if outside:
        raise RuntimeError(f"Review server differences outside this publication: {sorted(outside)}")
    if args.action == "inspect":
        database = subprocess.run([*ssh, "runuser -u shanshang -- node --input-type=module"],
                                  input=DATABASE_CHECK.encode(), capture_output=True, check=True)
        logging.info("Database inspection: %s", database.stdout.decode().strip())
        return
    output = ROOT / "deploy/out"
    output.mkdir(exist_ok=True)
    archive = output / f"reference-{version}.tar.gz"
    for site in ("admin", "device"):
        if not (ROOT / f"apps/{site}/dist/index.html").is_file():
            raise FileNotFoundError(f"Build {site} first")
    with tarfile.open(archive, "w:gz") as package:
        for name in server_files:
            package.add(ROOT / "apps/server/src" / name, arcname=f"server/src/{name}")
        for site in ("admin", "device"):
            package.add(ROOT / f"apps/{site}/dist", arcname=site)
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    remote_package = f"/tmp/reference-{version}.tar.gz"
    subprocess.run(["scp", "-o", "BatchMode=yes", *network_options, str(archive), f"{args.host}:{remote_package}"], check=True)
    database_before = DATABASE_CHECK.rsplit("console.log", 1)[0]
    remote = f"""
set -eu
previous='{expected}'
release='/opt/shanshang/releases/{version}'
test "$(readlink -f /opt/shanshang/current)" = "$previous"
test ! -e "$release"
test "$(sha256sum '{remote_package}' | cut -d' ' -f1)" = '{digest}'
cp -a "$previous" "$release"
tar -xzf '{remote_package}' -C "$release"
printf '%s\\n' '{version}' > "$release/VERSION"
chown -R root:root "$release"
chmod -R u=rwX,go=rX "$release"
test -s "$release/admin/index.html"
test -s "$release/device/index.html"
systemctl stop shanshang
trap 'systemctl start shanshang' EXIT
runuser -u shanshang -- env APP_DIR="$previous/server" bash "$previous/scripts/backup-db.sh"
runuser -u shanshang -- node --input-type=module > /tmp/reference-before-{version}.json <<'NODE'
{DATABASE_CHECK}
NODE
ln -s "$release" /opt/shanshang/current.reference-ui
mv -Tf /opt/shanshang/current.reference-ui /opt/shanshang/current
if ! systemctl restart shanshang; then
  ln -s "$previous" /opt/shanshang/current.reference-ui
  mv -Tf /opt/shanshang/current.reference-ui /opt/shanshang/current
  systemctl restart shanshang
  exit 1
fi
healthy=0
for attempt in $(seq 1 15); do
  if curl -fsS http://127.0.0.1:8300/api/health >/dev/null; then healthy=1; break; fi
  sleep 1
done
if test "$healthy" != 1; then
  ln -s "$previous" /opt/shanshang/current.reference-ui
  mv -Tf /opt/shanshang/current.reference-ui /opt/shanshang/current
  systemctl restart shanshang
  echo 'Health check failed; previous code restored, database backup retained' >&2
  exit 1
fi
if ! runuser -u shanshang -- node --input-type=module <<'NODE'
{database_before}
const before=JSON.parse(fs.readFileSync('/tmp/reference-before-{version}.json','utf8'));
if(migration!=='009_merchandising.sql') throw Error('Migration 009 missing');
if ('{args.profile}' === 'device-identity' && !db.prepare(
  "SELECT 1 FROM schema_migration WHERE name='010_device_identity_scope.sql'").get())
  throw Error('Migration 010 missing');
for(const [table,count] of Object.entries(before.counts))
  if(table!=='schema_migration' && counts[table]<count) throw Error('Rows lost in '+table);
const historical=createHash('sha256');
for(const row of db.prepare(`SELECT ${{eventColumns.join(',')}} FROM event WHERE id<=? ORDER BY id`).iterate(before.lastEventId))
  historical.update(JSON.stringify(row)+'\\n');
if(historical.digest('hex')!==before.eventDigest) throw Error('Historical events changed');
db.close();
console.log(JSON.stringify({{database:'verified',before:before.counts,after:counts,integrity,foreignKeys,migration,historicalEvents:'unchanged'}}));
NODE
then
  ln -s "$previous" /opt/shanshang/current.reference-ui
  mv -Tf /opt/shanshang/current.reference-ui /opt/shanshang/current
  systemctl restart shanshang
  echo 'Database check failed; previous code restored, database backup retained' >&2
  exit 1
fi
curl -fsS http://127.0.0.1/sl/admin/ >/dev/null
curl -fsS http://127.0.0.1/mc/ >/dev/null
readlink -f /opt/shanshang/current
systemctl is-active shanshang
"""
    logging.info("Archive %s SHA256 %s", archive, digest)
    published = subprocess.run([*ssh, "bash -s"], input=remote.encode(), capture_output=True)
    logging.info("Remote:\n%s", published.stdout.decode("utf-8", errors="replace"))
    if published.stderr:
        logging.info("Remote stderr:\n%s", published.stderr.decode("utf-8", errors="replace"))
    published.check_returncode()
    host = args.host.rsplit("@", 1)[-1]
    for site in ("admin", "device"):
        site_base = "/mc/" if site == "device" else "/sl/admin/"
        with urllib.request.urlopen(f"http://{host}{site_base}", timeout=20) as response:
            html = response.read()
        if html != (ROOT / f"apps/{site}/dist/index.html").read_bytes():
            raise RuntimeError(f"Public {site} index differs from local build")
        for resource in re.findall(rb'(?:src|href)="(' + re.escape(site_base.encode()) + rb'[^"]+)"', html):
            with urllib.request.urlopen(f"http://{host}{resource.decode()}", timeout=20) as response:
                if response.status != 200:
                    raise RuntimeError("Public resource failed")
    logging.info("Published %s; both public indexes and their entry assets verified", version)


if __name__ == "__main__":
    main()
