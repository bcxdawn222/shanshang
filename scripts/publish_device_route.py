"""Move the built device UI to /mc/ and retire its old public route."""
import argparse
from datetime import datetime
import hashlib
import logging
from pathlib import Path
import re
import subprocess
import tarfile
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
SITE = "/etc/nginx/conf.d/shanshang.conf"
LOCATIONS = "/etc/nginx/shanshang-locations.conf"


def fetch(url: str) -> tuple[int, bytes]:
    try:
        with urllib.request.urlopen(url, timeout=25) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["inspect", "publish", "verify"])
    parser.add_argument("host")
    parser.add_argument("--expected-release", required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_.@-]+", args.host):
        parser.error("Invalid host")
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", args.expected_release):
        parser.error("Invalid release")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    version = datetime.now().strftime("%Y%m%d-%H%M%S") + "-device-mc"
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", handlers=[
        logging.FileHandler(logs / f"{version}-{args.action}.log", encoding="utf-8"),
        logging.StreamHandler(),
    ])
    ssh = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", args.host]

    def remote(command: str, payload: bytes | None = None) -> bytes:
        result = subprocess.run([*ssh, command], input=payload, capture_output=True)
        if result.stderr:
            logging.info("SSH: %s", result.stderr.decode("utf-8", errors="replace").strip())
        if result.returncode:
            logging.error("Remote output: %s", result.stdout.decode("utf-8", errors="replace"))
        result.check_returncode()
        return result.stdout

    expected = f"/opt/shanshang/releases/{args.expected_release}"
    current = remote("readlink -f /opt/shanshang/current").decode().strip()
    if current != expected:
        raise RuntimeError(f"Release changed: {current}")
    base = f"http://{args.host.rsplit('@', 1)[-1]}"
    dist = ROOT / "apps/device/dist"
    if args.action != "verify":
        site = remote(f"cat {SITE}")
        locations = remote(f"cat {LOCATIONS}")
        if b"include /etc/nginx/shanshang-locations.conf;" not in site:
            raise RuntimeError("Current server does not include shanshang-locations.conf")
        if b"location ^~ /mc/" not in locations or b"location ^~ /sl/device/" not in locations:
            raise RuntimeError("Unexpected device routes")
        logging.info("Current release %s; /mc/ is served from the shared current release", current)
        if args.action == "inspect":
            return
        html = (dist / "index.html").read_bytes()
        if b'src="/mc/assets/' not in html or b"/sl/device/" in html:
            raise RuntimeError("Build the device UI with /mc/ base first")
        stage = logs / f"nginx-{version}"
        stage.mkdir()
        (stage / "site.previous.conf").write_bytes(site)
        (stage / "locations.previous.conf").write_bytes(locations)
        # 线上配置包含仓库模板中没有的运行时与顾客接口，发布设备网页时保留原样。
        (stage / "site.conf").write_bytes(site)
        (stage / "locations.conf").write_bytes(locations)
        package = ROOT / f"deploy/out/device-{version}.tar.gz"
        with tarfile.open(package, "w:gz") as archive:
            archive.add(dist, arcname="device")
            archive.add(stage / "site.conf", arcname="config/site.conf")
            archive.add(stage / "locations.conf", arcname="config/locations.conf")
        digest = hashlib.sha256(package.read_bytes()).hexdigest()
        remote_package = f"/tmp/device-{version}.tar.gz"
        subprocess.run(["scp", "-o", "BatchMode=yes", str(package), f"{args.host}:{remote_package}"], check=True)
        shell = f"""
set -eu
previous='{expected}'
release='/opt/shanshang/releases/{version}'
stage='/tmp/device-{version}'
backup='/var/backups/shanshang/nginx-{version}'
test "$(readlink -f /opt/shanshang/current)" = "$previous"
test "$(sha256sum {SITE} | cut -d' ' -f1)" = '{hashlib.sha256(site).hexdigest()}'
test "$(sha256sum {LOCATIONS} | cut -d' ' -f1)" = '{hashlib.sha256(locations).hexdigest()}'
test "$(sha256sum {remote_package} | cut -d' ' -f1)" = '{digest}'
test ! -e "$release"
test ! -e "$stage"
mkdir -p "$stage" "$backup"
cp -a {SITE} "$backup/site.conf"
cp -a {LOCATIONS} "$backup/locations.conf"
tar -xzf {remote_package} -C "$stage"
cp -a "$previous" "$release"
rm -rf "$release/device"
cp -a "$stage/device" "$release/device"
printf '%s\\n' '{version}' > "$release/VERSION"
chown -R root:root "$release/device"
chmod -R u=rwX,go=rX "$release/device"
rollback() {{
  ln -s "$previous" /opt/shanshang/current.device-mc
  mv -Tf /opt/shanshang/current.device-mc /opt/shanshang/current
}}
trap 'code=$?; if test "$code" != 0; then rollback; fi' EXIT
ln -s "$release" /opt/shanshang/current.device-mc
mv -Tf /opt/shanshang/current.device-mc /opt/shanshang/current
ready=0
for attempt in $(seq 1 20); do
  if test "$(curl -s -o /dev/null -w '%{{http_code}}' http://127.0.0.1/sl/device/)" = 410; then
    ready=1
    break
  fi
  sleep 0.5
done
test "$ready" = 1
curl -fsS http://127.0.0.1/mc/ >/dev/null
curl -fsS http://127.0.0.1/sl/admin/ >/dev/null
curl -fsS http://127.0.0.1/sl/api/health
test "$(curl -s -o /dev/null -w '%{{http_code}}' http://127.0.0.1/sl/device/)" = 410
test "$(curl -s -o /dev/null -w '%{{http_code}}' http://127.0.0.1/sl/device)" = 410
readlink -f /opt/shanshang/current
printf 'nginx backup: %s\\n' "$backup"
"""
        logging.info("Publication:\n%s", remote("bash -s", shell.encode()).decode())
    status, html = fetch(base + "/mc/")
    if status != 200 or html != (dist / "index.html").read_bytes():
        raise RuntimeError("Public /mc/ differs from the built device UI")
    for item in dist.rglob("*"):
        if item.is_file():
            url = base + "/mc/" + item.relative_to(dist).as_posix()
            code, body = fetch(url)
            if code != 200 or hashlib.sha256(body).digest() != hashlib.sha256(item.read_bytes()).digest():
                raise RuntimeError(f"Asset differs: {url}")
    for old in ("/sl/device", "/sl/device/", "/sl/device/assets/retired.js"):
        if fetch(base + old)[0] != 410:
            raise RuntimeError(f"Old route still available: {old}")
    for endpoint in ("/sl/admin/", "/sl/api/health"):
        if fetch(base + endpoint)[0] != 200:
            raise RuntimeError(f"Existing service unavailable: {endpoint}")
    logging.info("Verified /mc/ and all built resources; old device routes 410; admin and API healthy")


if __name__ == "__main__":
    main()
