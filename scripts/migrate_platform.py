"""分阶段迁移生产站点，使用 SSH 传输并保存不含口令的日志。"""
import argparse
from datetime import datetime
import hashlib
import logging
from pathlib import Path
import re
import shlex
import subprocess
import urllib.request

ROOT = Path(__file__).resolve().parents[1]


def remote(host: str, command: str, *, capture: bool = False) -> bytes:
    result = subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", host, "bash -se"],
                            input=command.encode(), stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if result.returncode or not capture:
        logging.info("%s\n%s", host, result.stdout.decode("utf-8", errors="replace").strip())
    result.check_returncode()
    return result.stdout


def transfer(source: str, target: str, names: list[str]) -> None:
    command = "tar -C / -czf - " + " ".join(shlex.quote(name.lstrip("/")) for name in names)
    with subprocess.Popen(["ssh", "-o", "BatchMode=yes", source, command],
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE) as sender:
        result = subprocess.run(["ssh", "-o", "BatchMode=yes", target, "tar -C / -xzf -"],
                                stdin=sender.stdout, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        sender.stdout.close()
        error = sender.stderr.read()
        code = sender.wait()
    if code or result.returncode:
        raise RuntimeError((error + result.stderr).decode("utf-8", errors="replace"))
    logging.info("SSH 加密传输完成：%s -> %s，%s", source, target, ", ".join(names))


def upload(host: str, source: Path, destination: str) -> None:
    subprocess.run(["scp", "-q", "-o", "BatchMode=yes", str(source), f"{host}:{destination}"], check=True)


def rendered(source: Path, directory: Path, domain: str, source_ip: str, target_ip: str) -> Path:
    text = source.read_text(encoding="utf-8").replace("@DOMAIN@", domain)
    text = text.replace("@SOURCE_IP@", source_ip).replace("@TARGET_IP@", target_ip)
    target = directory / source.name
    target.write_text(text, encoding="utf-8", newline="\n")
    return target


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["prepare", "certificate", "cutover", "verify", "compat", "renewal"])
    parser.add_argument("--source", default="root@47.116.6.0")
    parser.add_argument("--target", default="root@47.100.226.164")
    parser.add_argument("--domain", default="ntylxxgc.top")
    parser.add_argument("--release", default="20261103-164144-apple-device-ui")
    args = parser.parse_args()
    for value in (args.source, args.target, args.domain, args.release):
        if not re.fullmatch(r"[A-Za-z0-9_.@-]+", value):
            parser.error("主机、域名或版本格式不正确")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    log_path = logs / f"migration-{args.action}-{stamp}.log"
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", handlers=[
        logging.FileHandler(log_path, encoding="utf-8"), logging.StreamHandler(),
    ])
    stage = logs / "migration-config"
    stage.mkdir(exist_ok=True)
    source_ip = args.source.rsplit("@", 1)[-1]
    target_ip = args.target.rsplit("@", 1)[-1]
    release = f"/opt/shanshang/releases/{args.release}"
    remote_stage = "/root/shanshang-migration"
    files = {name: rendered(ROOT / "deploy/nginx" / name, stage, args.domain, source_ip, target_ip)
             for name in ("dedicated-nginx.conf", "dedicated-http.conf", "dedicated-https.conf", "legacy-forward.conf")}
    if args.action == "prepare":
        actual = remote(args.source, "readlink -f /opt/shanshang/current", capture=True).decode().strip()
        if actual != release:
            raise RuntimeError("旧站运行版本已变化，需先核对")
        remote(args.target, f"""
test ! -e /opt/shanshang/current
test ! -e /var/lib/shanshang/shanshang.db
install -d -m 700 {remote_stage}
dnf --disableexcludes=all -y install nginx certbot sqlite
id shanshang >/dev/null 2>&1 || useradd --system --home-dir /var/lib/shanshang --shell /usr/sbin/nologin shanshang
install -d -m 750 -o shanshang -g shanshang /var/lib/shanshang
install -d -m 700 -o shanshang -g shanshang /var/backups/shanshang
install -d -m 755 /var/www/letsencrypt /opt/shanshang/releases
cp -a /etc/nginx {remote_stage}/nginx-before
""")
        transfer(args.source, args.target, [release, "/opt/node-v22.22.0", "/etc/shanshang",
                                          "/etc/systemd/system/shanshang.service"])
        for name in ("dedicated-nginx.conf", "dedicated-http.conf"):
            upload(args.target, files[name], f"{remote_stage}/{name}")
        upload(args.target, ROOT / "deploy/nginx/shanshang.conf", f"{remote_stage}/locations.conf")
        upload(args.target, ROOT / "scripts/migration_fingerprint.mjs", f"{remote_stage}/fingerprint.mjs")
        remote(args.target, f"""
ln -s /opt/node-v22.22.0 /opt/node-current
ln -s /opt/node-current/bin/node /usr/local/bin/node
ln -s /opt/node-current/bin/npm /usr/local/bin/npm
ln -s {release} /opt/shanshang/current
chown -R root:root {release} /opt/node-v22.22.0
chmod -R u=rwX,go=rX {release}
chmod 600 /etc/shanshang/server.env
install -m 644 {remote_stage}/dedicated-nginx.conf /etc/nginx/nginx.conf
install -m 644 {remote_stage}/dedicated-http.conf /etc/nginx/conf.d/shanshang.conf
python3 - <<'PY'
from pathlib import Path
source = Path('{remote_stage}/locations.conf').read_text()
source = source.replace('location ^~ /sl/api/ {{', 'location ^~ /sl/api/ {{\\n    if (-f /etc/nginx/shanshang-maintenance) {{ return 503; }}')
Path('/etc/nginx/shanshang-locations.conf').write_text(source)
Path('/etc/nginx/shanshang-maintenance').touch()
PY
if test -f /etc/nginx/conf.d/default.conf; then mv /etc/nginx/conf.d/default.conf {remote_stage}/default.conf; fi
node --version
node -e "const D=require('{release}/server/node_modules/better-sqlite3'); const d=new D(':memory:'); console.log(d.pragma('integrity_check')); d.close()"
systemctl daemon-reload
nginx -t
systemctl enable --now nginx
curl -fsS http://127.0.0.1/mc/ >/dev/null
""")
    elif args.action == "certificate":
        with urllib.request.urlopen(f"http://{args.domain}/mc/", timeout=20) as response:
            if response.read() != (ROOT / "apps/device/dist/index.html").read_bytes():
                raise RuntimeError("域名未返回预期设备首页")
        remote(args.target, f"""
certbot certonly --webroot -w /var/www/letsencrypt -d {args.domain} -d www.{args.domain} --cert-name {args.domain} --non-interactive --agree-tos --register-unsafely-without-email
""")
        upload(args.target, files["dedicated-https.conf"], f"{remote_stage}/dedicated-https.conf")
        remote(args.target, f"""
install -m 644 {remote_stage}/dedicated-https.conf /etc/nginx/conf.d/shanshang.conf
python3 - <<'PY'
from pathlib import Path
p = Path('/etc/nginx/shanshang-locations.conf')
p.write_text(p.read_text().replace('/etc/shanshang/migration-maintenance', '/etc/nginx/shanshang-maintenance'))
Path('/etc/nginx/shanshang-maintenance').touch()
PY
nginx -t
systemctl reload nginx
""")
    elif args.action == "cutover":
        remote(args.source, f"test \"$(readlink -f /opt/shanshang/current)\" = '{release}'\n"
               f"install -d -m 700 {remote_stage}")
        upload(args.source, ROOT / "scripts/migration_fingerprint.mjs", f"{remote_stage}/fingerprint.mjs")
        upload(args.source, files["legacy-forward.conf"], f"{remote_stage}/legacy-forward.conf")
        remote(args.target, f"""
test -s /etc/letsencrypt/live/{args.domain}/fullchain.pem
test ! -e /var/lib/shanshang/shanshang.db
python3 - <<'PY'
from pathlib import Path
p = Path('/etc/nginx/shanshang-locations.conf')
p.write_text(p.read_text().replace('/etc/shanshang/migration-maintenance', '/etc/nginx/shanshang-maintenance'))
Path('/etc/nginx/shanshang-maintenance').touch()
PY
nginx -t
systemctl reload nginx
for n in $(seq 1 10); do
    if test "$(curl -s -o /dev/null -w '%{{http_code}}' http://127.0.0.1/sl/api/health)" = 503; then break; fi
    sleep 1
done
test "$(curl -s -o /dev/null -w '%{{http_code}}' http://127.0.0.1/sl/api/health)" = 503
""")
        switched = False
        try:
            remote(args.source, f"""
cp -a /etc/nginx/shanshang-locations.conf {remote_stage}/locations-before.conf
systemctl stop shanshang
runuser -u shanshang -- bash {release}/scripts/backup-db.sh
""")
            before = remote(args.source, f"node {remote_stage}/fingerprint.mjs", capture=True).strip()
            (logs / f"migration-before-{stamp}.json").write_bytes(before + b"\n")
            logging.info("旧站数据库与媒体校验：%s", before.decode())
            transfer(args.source, args.target, ["/var/lib/shanshang", "/var/backups/shanshang"])
            after = remote(args.target, f"node {remote_stage}/fingerprint.mjs", capture=True).strip()
            (logs / f"migration-after-{stamp}.json").write_bytes(after + b"\n")
            if before != after:
                raise RuntimeError("新旧数据库、媒体或版本指纹不一致")
            logging.info("新旧数据库文件、全表行数、媒体及版本 SHA256 完全一致")
            remote(args.target, f"""
chown -R shanshang:shanshang /var/lib/shanshang /var/backups/shanshang
python3 - <<'PY'
from pathlib import Path
p = Path('/etc/shanshang/server.env')
lines = p.read_text().splitlines()
updates = {{'PUBLIC_BASE_URL': 'https://{args.domain}/sl', 'COOKIE_SECURE': '1', 'LOG_DIR': '/var/lib/shanshang/logs'}}
result = [line for line in lines if line.split('=', 1)[0] not in updates]
result.extend(key + '=' + value for key, value in updates.items())
p.write_text('\\n'.join(result) + '\\n')
PY
chmod 600 /etc/shanshang/server.env
systemctl enable --now shanshang
for n in $(seq 1 20); do
    if curl -fsS http://127.0.0.1:8300/api/health; then break; fi
    sleep 1
done
curl -fsS http://127.0.0.1:8300/api/health
""")
            remote(args.source, f"""
install -m 644 {remote_stage}/legacy-forward.conf /etc/nginx/shanshang-locations.conf
nginx -t
systemctl reload nginx
""")
            remote(args.target, "rm /etc/nginx/shanshang-maintenance")
            switched = True
            remote(args.source, "systemctl disable shanshang")
            logging.info("切换完成；旧服务器仅转发闪裳请求，不再运行第二份业务数据库")
        finally:
            if not switched:
                remote(args.target, "systemctl stop shanshang || true")
                remote(args.source, f"install -m 644 {remote_stage}/locations-before.conf /etc/nginx/shanshang-locations.conf\n"
                       "nginx -t\nsystemctl reload nginx\nsystemctl start shanshang")
                logging.error("迁移未切换完成，已恢复旧站服务；目标副本保留，需检查日志后再操作")
    elif args.action == "compat":
        upload(args.source, files["legacy-forward.conf"], f"{remote_stage}/legacy-forward.conf")
        remote(args.source, f"""
install -m 644 {remote_stage}/legacy-forward.conf /etc/nginx/shanshang-locations.conf
nginx -t
systemctl reload nginx
""")
    elif args.action == "renewal":
        directory = "/etc/letsencrypt/renewal-hooks/deploy"
        upload(args.target, ROOT / "scripts/reload_nginx.py", f"{remote_stage}/reload_nginx.py")
        upload(args.target, ROOT / "scripts/reload_nginx.sh", f"{remote_stage}/reload_nginx.sh")
        remote(args.target, f"""
install -d -m 755 {directory}
install -m 644 {remote_stage}/reload_nginx.py {directory}/reload_nginx.py
install -m 755 {remote_stage}/reload_nginx.sh {directory}/shanshang-nginx.sh
python3 {directory}/reload_nginx.py
systemctl enable --now certbot-renew.timer
certbot renew --dry-run --noninteractive --no-random-sleep-on-renew
""")
    else:
        for url in (f"https://{args.domain}/mc/", f"https://{args.domain}/sl/admin/",
                    f"https://www.{args.domain}/mc/", f"https://{args.domain}/sl/api/health",
                    f"http://{source_ip}/sl/api/health", f"http://{source_ip}/mc/"):
            body = remote(args.source, f"curl -fsS --max-time 20 {shlex.quote(url)}", capture=True)
            if url.endswith("/mc/") and body != (ROOT / "apps/device/dist/index.html").read_bytes():
                raise RuntimeError("设备首页内容与迁移版本不一致")
            if url.endswith("/sl/admin/") and body != (ROOT / "apps/admin/dist/index.html").read_bytes():
                raise RuntimeError("后台首页内容与迁移版本不一致")
            logging.info("旧服务器外网核对 %s HTTP 200 SHA256 %s", url, hashlib.sha256(body).hexdigest())
        remote(args.target, "systemctl is-active shanshang nginx\n"
               "grep -E '^(PUBLIC_BASE_URL|COOKIE_SECURE|LOG_DIR)=' /etc/shanshang/server.env")
        remote(args.source, "systemctl is-active shanshang || test \"$?\" = 3\n"
               "systemctl is-enabled shanshang || test \"$?\" = 1")
    logging.info("阶段完成：%s；日志：%s", args.action, log_path)


if __name__ == "__main__":
    main()
