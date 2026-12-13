"""发布订阅效果功能：一致性备份、离线迁移预演、后端优先、失败回退应用。"""
import argparse
from datetime import datetime
import hashlib
import ipaddress
import json
import logging
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import urllib.request
from verify_device_release import build_public_opener

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("host")
    parser.add_argument("--expected-release", required=True)
    parser.add_argument("--feature", choices=["subscription", "consumer", "experience", "tryon-reference", "device-monitor", "character-recording", "device-sync", "coupon-scans", "garment-import", "garment-review", "garment-management", "character-diagnostics", "character-ads", "device-switch", "anti-reverse", "sizing-pin", "overseas-points"], default="subscription")
    parser.add_argument("--rehearse-only", action="store_true")
    parser.add_argument("--inspect-only", action="store_true")
    parser.add_argument("--bind-address", type=ipaddress.ip_address)
    parser.add_argument("--test-device-id", type=int)
    parser.add_argument("--test-merchant")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9_.@-]+", args.host):
        parser.error("Invalid SSH host")
    if not re.fullmatch(r"[a-zA-Z0-9_.-]+", args.expected_release):
        parser.error("Invalid expected release")
    if args.test_device_id is not None or args.test_merchant is not None:
        if (args.feature != "experience" or args.test_device_id is None or args.test_device_id <= 0
                or not args.test_merchant or not re.fullmatch(r"[a-zA-Z0-9_.-]+", args.test_merchant)):
            parser.error("Test access requires --feature experience, a positive --test-device-id and --test-merchant")
    suffix = {"subscription":"-subscription-value","consumer":"-fit-commerce","experience":"-device-experience",
              "tryon-reference":"-tryon-reference", "device-monitor":"-device-monitor",
              "character-recording":"-character-recording", "device-sync":"-device-sync", "coupon-scans":"-coupon-scans",
              "garment-import":"-garment-import", "garment-review":"-garment-review",
              "garment-management":"-garment-management", "character-diagnostics":"-character-diagnostics",
              "character-ads":"-character-ads", "device-switch":"-device-switch",
              "anti-reverse":"-anti-reverse", "sizing-pin":"-sizing-pin", "overseas-points":"-overseas-points"}[args.feature]
    version = datetime.now().strftime("%Y%m%d-%H%M%S") + suffix
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", handlers=[
        logging.FileHandler(logs / f"deploy-{version}.log", encoding="utf-8"), logging.StreamHandler()])
    logging.info("COMMAND: %s", subprocess.list2cmdline([sys.executable, *sys.argv]))
    if args.bind_address:
        urllib.request.install_opener(build_public_opener(str(args.bind_address), direct=True))
    if args.inspect_only:
        remote_probe = """
import hashlib,json,pathlib
release=pathlib.Path('/opt/shanshang/current').resolve()
server=release/'server'/'src'
print(json.dumps({'release':release.name,'files':{
  str(p.relative_to(server)):hashlib.sha256(p.read_bytes()).hexdigest()
  for p in server.rglob('*') if p.is_file()}}))
"""
        network = ["-b", str(args.bind_address)] if args.bind_address else []
        result = subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", *network,
                                 args.host, "bash -s"], input=("python3 - <<'PY'\n" + remote_probe + "\nPY\n").encode(),
                                capture_output=True, check=True)
        remote_files = json.loads(result.stdout)
        if remote_files["release"] != args.expected_release:
            raise RuntimeError("线上版本已变化，拒绝继续")
        local_files = {p.relative_to(ROOT / "apps/server/src").as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
                       for p in (ROOT / "apps/server/src").rglob("*") if p.is_file()}
        changed = sorted(name for name in local_files if local_files[name] != remote_files["files"].get(name))
        removed = sorted(set(remote_files["files"]) - set(local_files))
        logging.info("线上版本：%s；服务端差异：%s；仅线上存在：%s", remote_files["release"], changed, removed)
        return
    archive = ROOT / "deploy/out" / f"{version}.tar.gz"
    archive.parent.mkdir(exist_ok=True)
    with tarfile.open(archive, "w:gz") as package:
        for site in (("admin",) if args.feature == "garment-review" else ("admin", "device")):
            dist = ROOT / f"apps/{site}/dist"
            if not (dist / "index.html").is_file():
                raise FileNotFoundError(f"Build {site} through scripts/manage.py first")
            package.add(dist, arcname=site)
        package.add(ROOT / "apps/server/src", arcname="apps/server/src")
        package.add(ROOT / "apps/server/package.json", arcname="apps/server/package.json")
        package.add(ROOT / "packages/shared/src", arcname="packages/shared/src")
        package.add(ROOT / "packages/shared/package.json", arcname="packages/shared/package.json")
        package.add(ROOT / "scripts/subscription-release-check.mjs", arcname="scripts/subscription-release-check.mjs")
        if args.feature in ("character-recording", "character-diagnostics", "character-ads", "device-switch", "anti-reverse", "sizing-pin"):
            package.add(ROOT / "scripts/character-recording-check.mjs", arcname="scripts/character-recording-check.mjs")
        if args.feature in ("consumer", "experience"):
            package.add(ROOT / "deploy/nginx/consumer-pickup.conf", arcname="consumer-pickup-nginx.conf")
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    network = ["-o", f"BindAddress={args.bind_address}"] if args.bind_address else []
    ssh = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", *network, args.host]
    previous = f"/opt/shanshang/releases/{args.expected_release}"
    probe = subprocess.run([*ssh, "readlink -f /opt/shanshang/current"], capture_output=True, text=True, check=True)
    if probe.stdout.strip() != previous:
        raise RuntimeError("线上版本已变化，拒绝覆盖")
    preserved_device = None
    if args.feature == "garment-review":
        preserved_device = subprocess.run(
            [*ssh, f"cat {previous}/device/index.html"], capture_output=True, check=True).stdout
    remote_archive = f"/tmp/{version}.tar.gz"
    subprocess.run(["scp", "-o", "BatchMode=yes", *network, str(archive), f"{args.host}:{remote_archive}"], check=True)
    remote = (ROOT / "scripts/deploy_subscription_remote.sh").read_text(encoding="utf-8")
    for key, value in {"@PREVIOUS@": previous, "@VERSION@": version, "@FEATURE@": args.feature,
                       "@MIGRATION@": {"subscription":"011_subscriptions.sql","consumer":"012_consumer.sql",
                                        "experience":"013_device_experience.sql","tryon-reference":"014_tryon_reference.sql",
                                        "device-monitor":"015_device_performance.sql",
                                        "character-recording":"016_character_recording.sql", "device-sync":"016_character_recording.sql",
                                        "coupon-scans":"017_snapshot_scans.sql",
                                        "garment-import":"018_optional_garment_tags.sql",
                                        "garment-review":"019_garment_advance_review.sql",
                                        "garment-management":"020_garment_retail_prices.sql",
                                        "character-diagnostics":"021_recording_source.sql",
                                        "character-ads":"024_character_floating_ads.sql",
                                        "device-switch":"025_hot_indexes.sql",
                                        "anti-reverse":"025_hot_indexes.sql",
                                        "sizing-pin":"031_contact_site_extras.sql",
                                        "overseas-points":"032_overseas_admin_points_addon.sql"}[args.feature],
                       "@REHEARSE_ONLY@": "1" if args.rehearse_only else "0",
                       "@TEST_DEVICE_ID@": str(args.test_device_id or ""),
                       "@TEST_MERCHANT@": args.test_merchant or "",
                       "@ARCHIVE@": remote_archive, "@DIGEST@": digest}.items():
        remote = remote.replace(key, value)
    result = subprocess.run([*ssh, "bash -s"], input=remote.encode("utf-8"), capture_output=True)
    logging.info("远程输出：\n%s", result.stdout.decode("utf-8", errors="replace"))
    if result.stderr:
        logging.info("远程诊断：\n%s", result.stderr.decode("utf-8", errors="replace"))
    result.check_returncode()
    logging.info("REMOTE EXIT: %s", result.returncode)
    if args.rehearse_only:
        logging.info("仅完成备份与副本预演，未切换应用、未修改生产配置；远端备份 /opt/shanshang/backups/%s", version)
        return
    hostname = args.host.rsplit("@", 1)[-1]
    for site, prefix in (("admin", "/sl/admin/"), ("device", "/mc/")):
        with urllib.request.urlopen(f"http://{hostname}{prefix}", timeout=20) as response:
            html = response.read()
        expected = preserved_device if site == "device" and preserved_device is not None else (
            ROOT / f"apps/{site}/dist/index.html").read_bytes()
        if html != expected:
            raise RuntimeError(f"Public {site} index differs from the build")
        for resource in re.findall(rb'(?:src|href)="(' + re.escape(prefix.encode()) + rb'[^"]+)"', html):
            with urllib.request.urlopen(f"http://{hostname}{resource.decode()}", timeout=20) as response:
                if response.status != 200:
                    raise RuntimeError("Public asset unavailable")
    logging.info("发布成功 %s；旧版本 %s；归档 %s SHA256 %s", version, previous, archive, digest)
    logging.info("数据库备份目录 /opt/shanshang/backups/%s；未写入生产测试事件，未触发付费测试", version)


if __name__ == "__main__":
    main()
