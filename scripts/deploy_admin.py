"""Publish a built frontend in a new release, preserving the running backend."""
import argparse
from datetime import datetime
import hashlib
from html.parser import HTMLParser
import ipaddress
import logging
from pathlib import Path
import re
import subprocess
import tarfile
from urllib.parse import urlsplit
import urllib.request
from verify_device_release import build_public_opener, read_public_resource

ROOT = Path(__file__).resolve().parents[1]


class EntryAssets(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.urls: list[str] = []
        self.resources: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attributes = dict(attrs)
        self.resources.extend(value for name, value in attrs if name in ("src", "href") and value)
        if tag == "script" and "src" in attributes:
            self.urls.append(attributes["src"] or "")
        elif tag == "link" and {"stylesheet", "modulepreload"} & set((attributes.get("rel") or "").lower().split()):
            self.urls.append(attributes.get("href") or "")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("host")
    parser.add_argument("--expected-release", required=True)
    parser.add_argument("--label", default="role-upload")
    parser.add_argument("--site", choices=["admin", "device"], default="admin")
    parser.add_argument("--bind-address", type=ipaddress.ip_address, help="本机 SSH 和公网 HTTP 核验出口地址")
    args = parser.parse_args()
    site_base = "/mc/" if args.site == "device" else "/sl/admin/"
    if not re.fullmatch(r"[a-zA-Z0-9_.@-]+", args.host):
        parser.error("Invalid SSH host")
    if not re.fullmatch(r"[a-zA-Z0-9_.-]+", args.expected_release):
        parser.error("Invalid expected release")
    if not re.fullmatch(r"[a-z0-9-]+", args.label):
        parser.error("Invalid release label")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    version = datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + args.label
    log_path = logs / f"deploy-{args.site}-{version}.log"
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s",
                        handlers=[logging.FileHandler(log_path, encoding="utf-8"), logging.StreamHandler()])
    if args.bind_address:
        urllib.request.install_opener(build_public_opener(str(args.bind_address), direct=True))
    dist = ROOT / f"apps/{args.site}/dist"
    if not (dist / "index.html").is_file():
        raise FileNotFoundError(f"Build {args.site} through scripts/manage.py first")
    built_html = (dist / "index.html").read_bytes()
    entries = EntryAssets()
    entries.feed(built_html.decode("utf-8"))
    if not any(Path(urlsplit(resource).path).suffix in (".js", ".css") for resource in entries.urls):
        raise RuntimeError("Built HTML has no entry JS/CSS assets")
    for resource in entries.urls:
        url = urlsplit(resource)
        if url.scheme or url.netloc or not url.path.startswith(site_base):
            raise RuntimeError(f"Built entry asset has invalid base (expected {site_base}): {resource}")
        if not (dist / url.path[len(site_base):]).is_file():
            raise RuntimeError(f"Built entry asset is missing: {resource}")
    runtime = dist / "head-runtime"
    if args.site == "device" and runtime.is_dir() and not (runtime / "vision_wasm_module_internal.wasm.gz").is_file():
        raise RuntimeError("Built head-runtime is missing vision_wasm_module_internal.wasm.gz; prepare before building")
    output = ROOT / "deploy/out"
    output.mkdir(exist_ok=True)
    archive = output / f"{args.site}-{version}.tar.gz"
    with tarfile.open(archive, "w:gz") as package:
        package.add(dist, arcname=args.site)
        if args.site == "device" and (dist / "head-runtime").is_dir():
            package.add(ROOT / "deploy/nginx/head-runtime.conf", arcname="head-runtime-nginx.conf")
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    logging.info("Archive %s SHA256 %s", archive, digest)
    network_options = ["-o", f"BindAddress={args.bind_address}"] if args.bind_address else []
    ssh = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", *network_options, args.host]
    probe = subprocess.run([*ssh, "readlink -f /opt/shanshang/current"],
                           capture_output=True, text=True)
    if probe.stderr:
        logging.info("SSH: %s", probe.stderr.strip())
    probe.check_returncode()
    current = probe.stdout.strip()
    expected = f"/opt/shanshang/releases/{args.expected_release}"
    if current != expected:
        raise RuntimeError(f"Production release changed: {current}; expected: {expected}")
    host_name = args.host.rsplit("@", 1)[-1]
    public_before, mime_before = read_public_resource(f"http://{host_name}{site_base}")
    if not public_before or mime_before != "text/html":
        raise RuntimeError("Public preflight did not return the current frontend HTML")
    logging.info("Public preflight passed; bound interface: %s", args.bind_address)
    remote_package = f"/tmp/{args.site}-{version}.tar.gz"
    subprocess.run(["scp", "-o", "BatchMode=yes", *network_options, str(archive), f"{args.host}:{remote_package}"], check=True)
    recovery = f"""
set -Eeuo pipefail
previous='{expected}'
release='/opt/shanshang/releases/{version}'
nginx_backup='/etc/nginx/shanshang-locations.conf.{version}.bak'
rollback() {{
  if test "$(readlink -f /opt/shanshang/current)" != "$release"; then
    echo 'Rollback skipped: current no longer points to this release' >&2
    return 0
  fi
  ln -sfn "$previous" /opt/shanshang/current.{version}.rollback
  mv -Tf /opt/shanshang/current.{version}.rollback /opt/shanshang/current
  if test -f "$nginx_backup"; then
    cp "$nginx_backup" /etc/nginx/shanshang-locations.conf
    nginx -t
    systemctl reload nginx
  fi
  echo 'Publication failed; previous release restored' >&2
}}
"""
    remote = recovery + f"""
test "$(readlink -f /opt/shanshang/current)" = "$previous"
test ! -e "$release"
test "$(sha256sum '{remote_package}' | cut -d' ' -f1)" = '{digest}'
cp -a "$previous" "$release"
trap 'status=$?; trap - ERR; rollback; exit "$status"' ERR
test "$release" != "$previous"
test ! -L "$release/{args.site}"
rm -rf -- "$release/{args.site}"
tar -xzf '{remote_package}' -C "$release"
printf '%s\\n' '{version}' > "$release/VERSION"
test -s "$release/{args.site}/index.html"
if test '{args.site}' = device && test -d "$release/device/head-runtime"; then
  test -s "$release/device/head-runtime/vision_wasm_module_internal.wasm.gz"
fi
ln -sfn "$release" /opt/shanshang/current.{version}.activate
mv -Tf /opt/shanshang/current.{version}.activate /opt/shanshang/current
if test '{args.site}' = device && test -d "$release/device/head-runtime"; then
  cp /etc/nginx/shanshang-locations.conf "$nginx_backup"
  python3 - "$release/head-runtime-nginx.conf" <<'PY'
from pathlib import Path
import re
import sys
config = Path('/etc/nginx/shanshang-locations.conf')
text = config.read_text(encoding='utf-8')
fragment = Path(sys.argv[1]).read_text(encoding='utf-8').strip() + '\\n'
begin = '# BEGIN SHANSHANG HEAD RUNTIME'
end = '# END SHANSHANG HEAD RUNTIME'
if begin in text:
    if end not in text[text.index(begin):]:
        raise RuntimeError('Head runtime nginx fragment has no END marker')
    text = re.sub(re.escape(begin) + r'.*?' + re.escape(end) + r'\\n?', lambda match: fragment, text, flags=re.S)
else:
    text = text.rstrip() + '\\n' + fragment
config.write_text(text, encoding='utf-8')
PY
  nginx -t
  systemctl reload nginx
fi
curl -fsS http://127.0.0.1:8300/api/health
curl -fsS http://127.0.0.1{site_base} >/dev/null
readlink -f /opt/shanshang/current
systemctl is-active shanshang
trap - ERR
"""
    try:
        result = subprocess.run([*ssh, "bash -s"], input=remote.encode("utf-8"), capture_output=True)
        logging.info("Remote result:\n%s", result.stdout.decode("utf-8", errors="replace"))
        if result.stderr:
            logging.info("Remote stderr:\n%s", result.stderr.decode("utf-8", errors="replace"))
        result.check_returncode()
        host_name = args.host.rsplit("@", 1)[-1]
        html, _ = read_public_resource(f"http://{host_name}{site_base}")
        if html != built_html:
            raise RuntimeError(f"Public index differs from the built {args.site} index")
        for resource in dict.fromkeys(resource for resource in entries.resources if resource.startswith(site_base)):
            url = f"http://{host_name}{resource}"
            read_public_resource(url)
    except Exception:
        logging.exception("Publication or public verification failed; requesting conditional SSH rollback")
        try:
            result = subprocess.run([*ssh, "bash -s"], input=(recovery + "\nrollback\n").encode("utf-8"),
                                    capture_output=True)
            logging.error("Rollback output:\n%s\n%s", result.stdout.decode("utf-8", errors="replace"),
                          result.stderr.decode("utf-8", errors="replace"))
            result.check_returncode()
        except Exception:
            logging.exception("Conditional SSH rollback failed; remote state requires verification")
        raise
    logging.info("Published %s %s; previous %s; public index and entry assets verified", args.site, version, args.expected_release)
    logging.info("Log: %s", log_path)


if __name__ == "__main__":
    main()
