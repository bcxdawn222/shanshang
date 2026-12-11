"""只读核对设备前端发布、公共资源及后台服务健康。"""
import argparse
from datetime import datetime
import hashlib
import http.client
import ipaddress
import json
import logging
from pathlib import Path
import re
import subprocess
import time
import urllib.error
import urllib.request
from functools import partial

ROOT = Path(__file__).resolve().parents[1]


def build_public_opener(bind_address: str | None = None, direct: bool = False) -> urllib.request.OpenerDirector:
    handlers: list[urllib.request.BaseHandler] = [urllib.request.ProxyHandler({})] if direct or bind_address else []
    if bind_address:
        class BoundHTTPHandler(urllib.request.HTTPHandler):
            def http_open(self, request: urllib.request.Request) -> http.client.HTTPResponse:
                return self.do_open(partial(http.client.HTTPConnection, source_address=(bind_address, 0)), request)

        class BoundHTTPSHandler(urllib.request.HTTPSHandler):
            def https_open(self, request: urllib.request.Request) -> http.client.HTTPResponse:
                return self.do_open(partial(http.client.HTTPSConnection, source_address=(bind_address, 0)), request,
                                    context=self._context)

        handlers.extend([BoundHTTPHandler(), BoundHTTPSHandler()])
    return urllib.request.build_opener(*handlers)


def read_public_resource(url: str) -> tuple[bytes, str]:
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=30) as response:
                return response.read(), response.headers.get_content_type()
        except urllib.error.HTTPError as error:
            logging.error("公网资源HTTP错误: %s (%s)，响应Server=%s Via=%s", url, error.code,
                          error.headers.get('Server', ''), error.headers.get('Via', ''))
            raise
        except (OSError, http.client.HTTPException) as error:
            if attempt == 2:
                raise RuntimeError(f"公网资源读取失败: {url}") from error
            logging.warning("公网连接中断，重试%s/2: %s (%s)", attempt + 1, url, error)
            time.sleep(1)
    raise RuntimeError("公网资源读取未执行")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("host")
    parser.add_argument("--release", required=True)
    parser.add_argument("--backend-release", help="仅发布前端时，核对保持运行的原后端版本")
    parser.add_argument("--backup-version", help="同时核对本次发布前后环境与Nginx配置未改变")
    parser.add_argument("--monitor", action="store_true", help="同时核对015设备性能表")
    parser.add_argument("--recording", action="store_true", help="同时核对016录像表和本地转换组件")
    parser.add_argument("--bind-address", type=ipaddress.ip_address, help="本机SSH和公网HTTP核验出口地址")
    parser.add_argument("--direct", action="store_true", help="仅本进程直连公网，不更改系统代理设置")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9_.@-]+", args.host):
        parser.error("Invalid SSH host")
    if not re.fullmatch(r"[a-zA-Z0-9_.-]+", args.release):
        parser.error("Invalid release")
    if args.backend_release and not re.fullmatch(r"[a-zA-Z0-9_.-]+", args.backend_release):
        parser.error("Invalid backend release")
    if args.backup_version and not re.fullmatch(r"[a-zA-Z0-9_.-]+", args.backup_version):
        parser.error("Invalid backup version")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    log = logs / f"device-release-check-{datetime.now():%Y%m%d-%H%M%S}.log"
    logging.basicConfig(level=logging.INFO, handlers=[
        logging.FileHandler(log, encoding="utf-8"), logging.StreamHandler(),
    ])
    logging.info("公网核验传输: direct=%s, systemProxyPresent=%s", args.direct, bool(urllib.request.getproxies()))
    if args.direct or args.bind_address:
        urllib.request.install_opener(build_public_opener(str(args.bind_address) if args.bind_address else None, args.direct))
    dist = ROOT / "apps/device/dist"
    files = {file.relative_to(dist).as_posix(): hashlib.sha256(file.read_bytes()).hexdigest()
             for file in dist.rglob("*") if file.is_file()}
    admin_dist = ROOT / "apps/admin/dist"
    admin_files = {file.relative_to(admin_dist).as_posix(): hashlib.sha256(file.read_bytes()).hexdigest()
                   for file in admin_dist.rglob("*") if file.is_file()}
    if not files or not admin_files:
        raise RuntimeError("缺少本地构建")
    remote_script = """
import hashlib,json,os,pathlib,sqlite3,subprocess,sys,urllib.request,urllib.error
payload=json.loads(sys.stdin.readline())
current=pathlib.Path('/opt/shanshang/current').resolve()
assert current.name==payload['release'], str(current)
device=current/'device'
actual={f.relative_to(device).as_posix():hashlib.sha256(f.read_bytes()).hexdigest()
        for f in device.rglob('*') if f.is_file()}
assert actual==payload['files'], 'Device assets differ or contain retired files'
admin=current/'admin'
admin_actual={f.relative_to(admin).as_posix():hashlib.sha256(f.read_bytes()).hexdigest()
              for f in admin.rglob('*') if f.is_file()}
assert admin_actual==payload['adminFiles'], 'Admin assets differ or contain retired files'
assert subprocess.check_output(['systemctl','is-active','shanshang'],timeout=20).decode('utf-8').strip()=='active'
pid=subprocess.check_output(['systemctl','show','shanshang','-p','MainPID','--value'],timeout=20).decode('utf-8').strip()
cwd=os.readlink('/proc/'+pid+'/cwd')
expected_backend=pathlib.Path('/opt/shanshang/releases')/payload['backendRelease']/'apps/server'
assert cwd==str(expected_backend), cwd
if payload['backupVersion']:
    backup=pathlib.Path('/opt/shanshang/backups')/payload['backupVersion']
    for source,saved in [('/etc/shanshang/server.env','server.env'),
                         ('/etc/nginx/shanshang-locations.conf','nginx-locations.conf')]:
        assert pathlib.Path(source).read_bytes()==(backup/saved).read_bytes(), source+' changed'
db=sqlite3.connect('file:/var/lib/shanshang/shanshang.db?mode=ro',uri=True)
try:
    assert db.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
    assert db.execute('PRAGMA foreign_key_check').fetchall()==[]
    assert db.execute("SELECT COUNT(*) FROM schema_migration WHERE name='014_tryon_reference.sql'").fetchone()[0]==1
    reference=[c for c in db.execute('PRAGMA table_info(garment)') if c[1]=='tryon_reference_key']
    assert len(reference)==1 and reference[0][3]==0, 'Reference column must be nullable'
    if payload['monitor']:
        assert db.execute("SELECT COUNT(*) FROM schema_migration WHERE name='015_device_performance.sql'").fetchone()[0]==1
        assert db.execute('SELECT COUNT(*) FROM device_performance').fetchone()[0]>=0
    if payload['recording']:
        assert db.execute("SELECT COUNT(*) FROM schema_migration WHERE name='016_character_recording.sql'").fetchone()[0]==1
        assert db.execute('SELECT COUNT(*) FROM character_recording').fetchone()[0]>=0
        subprocess.check_call(['ffmpeg','-version'],stdout=subprocess.DEVNULL,timeout=20)
        subprocess.check_call(['ffprobe','-version'],stdout=subprocess.DEVNULL,timeout=20)
        user=subprocess.check_output(['systemctl','show','shanshang','-p','User','--value'],timeout=20).decode().strip()
        assert user, 'Service user must be explicit'
        codec=subprocess.check_output(['runuser','-u',user,'--','node',str(current/'scripts/character-recording-check.mjs'),
                                      str(current/'server')],timeout=60).decode('utf-8')
        assert 'PASS' in codec, 'Service-user video conversion failed'
finally:
    db.close()
public=json.loads(subprocess.check_output(['node','--env-file=/etc/shanshang/server.env',
  '--input-type=module','-e',"import {loadConfig} from './server/src/config.js';console.log(JSON.stringify(loadConfig().publicBaseUrl))"],
  cwd=current,timeout=30).decode('utf-8'))
if payload['recording']:
    assert public.startswith('https://'), 'Recording public URL must use HTTPS'
    with urllib.request.urlopen(public+'/api/health',timeout=20) as response:
        assert json.loads(response.read()).get('ok') is True
    for suffix in ('','/file'):
        try:
            urllib.request.urlopen(public+'/api/consumer/recordings/'+'a'*64+suffix,timeout=20)
        except urllib.error.HTTPError as error:
            assert error.code==404 and json.loads(error.read()).get('error',{}).get('code')=='RECORDING_NOT_FOUND'
        else:
            raise RuntimeError('Unknown recording token unexpectedly returned a file')
print(json.dumps({'release':current.name,'deviceResources':len(actual),'adminResources':len(admin_actual),
      'backendCwd':cwd,'migration014':True,'configUnchanged':bool(payload['backupVersion']),
      'publicBaseUrl':public,'serverPublicHttpsChecked':payload['recording']},ensure_ascii=False))
"""
    # 用UTF-8字节传递脚本，避免Windows OpenSSH改写多行命令参数。
    payload = json.dumps({"release": args.release, "files": files, "adminFiles": admin_files,
                          "backendRelease": args.backend_release or args.release,
                          "backupVersion": args.backup_version, "monitor": args.monitor, "recording": args.recording})
    remote_script = remote_script.replace("payload=json.loads(sys.stdin.readline())",
                                          f"payload=json.loads({payload!r})")
    command = f"python3 - <<'PY'\n{remote_script}\nPY\n"
    network = ["-o", f"BindAddress={args.bind_address}"] if args.bind_address else []
    result = subprocess.run([
        "ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15",
        "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3",
        *network, args.host, "bash -s",
    ], input=command.encode("utf-8"), capture_output=True, timeout=120)
    if result.stderr:
        logging.info("SSH诊断: %s", result.stderr.decode("utf-8", errors="replace").strip())
    if result.returncode != 0 and result.stdout:
        logging.error("SSH输出: %s", result.stdout.decode("utf-8", errors="replace").strip())
    result.check_returncode()
    logging.info("SSH资源校验: %s", result.stdout.decode("utf-8").strip())
    remote = json.loads(result.stdout)
    if args.recording:
        if remote["serverPublicHttpsChecked"] is not True:
            raise RuntimeError("服务器HTTPS检查未执行")
        logging.info("PASS 服务器经正式HTTPS验证证书、健康及录像页面/文件路由；未关闭证书校验，未创建生产测试录像")
    origin = f"http://{args.host.rsplit('@', 1)[-1]}"
    checked = 0
    for prefix, resources in (("/mc/", files), ("/sl/admin/", admin_files)):
        for relative, digest in resources.items():
            if relative != "index.html" and Path(relative).suffix not in (".js", ".css"):
                continue
            body, mime = read_public_resource(f"{origin}{prefix}{relative}")
            if hashlib.sha256(body).hexdigest() != digest:
                raise RuntimeError(f"公网资源哈希不一致: {prefix}{relative}")
            if Path(relative).suffix == ".js" and mime not in ("text/javascript", "application/javascript"):
                raise RuntimeError(f"JavaScript MIME错误: {relative}: {mime}")
            if Path(relative).suffix == ".css" and mime != "text/css":
                raise RuntimeError(f"CSS MIME错误: {relative}: {mime}")
            checked += 1
    with urllib.request.urlopen(f"{origin}/sl/api/health", timeout=20) as response:
        health = json.loads(response.read())
    if health.get("ok") is not True:
        raise RuntimeError("公网健康接口失败")
    logging.info("公共健康接口: %s", health)
    with urllib.request.urlopen(f"{origin}/mc/download/", timeout=20) as response:
        html = response.read().decode("utf-8")
    installers = re.findall(r'''href=["']([^"']+\.exe)["']''', html)
    if not installers:
        raise RuntimeError("下载页缺少安装包")
    for installer in installers:
        url = urllib.request.urljoin(f"{origin}/mc/download/", installer)
        if urllib.request.urlsplit(url).hostname != urllib.request.urlsplit(origin).hostname:
            raise RuntimeError("安装包指向其他主机")
        with urllib.request.urlopen(urllib.request.Request(url, method="HEAD"), timeout=20) as response:
            if int(response.headers.get("Content-Length", "0")) <= 1024:
                raise RuntimeError("安装包为空或返回网页")
    if any("headDetector.worker" in file for file in files):
        raise RuntimeError("构建仍包含试穿分割Worker")
    sdk = [file for file in files if file.startswith("assets/rt-core-") and file.endswith(".js")]
    if len(sdk) != 1:
        raise RuntimeError("实时渲染核心构建文件数量错误")
    logging.info("已核对 %s 个公网HTML/JS/CSS，SDK: %s；未请求密钥或启动真实试穿", checked, sdk[0])
    logging.info("日志: %s", log)


if __name__ == "__main__":
    main()
