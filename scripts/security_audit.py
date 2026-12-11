"""只读安全取证与依赖核查，不发送攻击请求或修改服务器配置。"""
import argparse
from datetime import datetime
import json
import logging
from pathlib import Path
import shutil
import socket
import subprocess
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "discuss/security-audit-20261107"
REMOTE = r'''
import collections,datetime,gzip,hashlib,json,os,pathlib,re,sqlite3,subprocess
def command(args):
    p=subprocess.run(args,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=30)
    return p.stdout.decode('utf-8','replace'),p.returncode
result={}
result['utc']=datetime.datetime.utcnow().isoformat()+'Z'
current=pathlib.Path('/opt/shanshang/current').resolve()
result['current']=str(current)
pid,_=command(['systemctl','show','shanshang','-p','MainPID','--value'])
pid=pid.strip()
if pid.isdigit() and pid!='0':
    result['backend']=os.readlink('/proc/'+pid+'/cwd')
    environment=pathlib.Path('/proc/'+pid+'/environ').read_bytes().split(b'\0')
    safe={}; actual_env={}
    for entry in environment:
        key,sep,value=entry.partition(b'=')
        key=key.decode('utf-8','replace')
        actual_env[key]=value.decode('utf-8','replace')
        if not sep: continue
        if re.search('KEY|SECRET|PASSWORD|TOKEN|PRIVATE|CERT|WECHAT|ADMIN',key,re.I):
            safe[key]='configured' if value else 'empty'
        elif key in ('NODE_ENV','HOST','PORT','TRUST_PROXY','PUBLIC_BASE_URL','DATA_DIR','COOKIE_SECURE'):
            safe[key]=value.decode('utf-8','replace')
    result['environment']=safe
    result['nonsecret_limits']={k:actual_env.get(k,'default') for k in ('XMAX_KEY_EXPIRE_SECONDS','XMAX_KEY_POINTS_LIMIT','CONSUMER_ONLINE_ENABLED','CONSUMER_CHARACTER_ENABLED','CONSUMER_TEST_DEVICE_IDS')}
    root=pathlib.Path(result['backend'])
    result['source_hashes']={str(p.relative_to(root)):hashlib.sha256(p.read_bytes()).hexdigest()
        for p in list((root/'src').rglob('*.js'))+list((root/'src').rglob('*.ts'))+list(root.glob('package*.json')) if p.is_file()}
    dbpath=actual_env.get('DB_FILE',os.path.join(actual_env.get('DATA_DIR','/var/lib/shanshang'),'shanshang.db'))
    if pathlib.Path(dbpath).exists():
        connection=sqlite3.connect('file:'+dbpath+'?mode=ro',uri=True)
        connection.execute('PRAGMA query_only=ON')
        since=int((datetime.datetime.utcnow()-datetime.timedelta(hours=48)-datetime.datetime(1970,1,1)).total_seconds()*1000)
        result['audit48h']=[dict(zip(('action','ip','count'),row)) for row in
            connection.execute('SELECT action,ip,count(*) FROM audit_log WHERE created_at>=? GROUP BY action,ip ORDER BY count(*) DESC LIMIT 35',(since,))]
        result['account_summary']=list(connection.execute('SELECT role,status,count(*) FROM account GROUP BY role,status'))
        result['device_summary']=list(connection.execute('SELECT status,count(*) FROM device GROUP BY status'))
        result['database_permissions']=oct(pathlib.Path(dbpath).stat().st_mode&0o777)
        connection.close()
result['listeners']=command(['ss','-lntup'])[0]
result['service']=command(['systemctl','show','shanshang','-p','User','-p','Group','-p','NoNewPrivileges','-p','ProtectSystem','-p','PrivateTmp'])[0]
result['ssh_settings']=command(['sshd','-T'])[0]
result['ssh_settings']='\n'.join(x for x in result['ssh_settings'].splitlines()
    if x.split(' ',1)[0] in ('permitrootlogin','passwordauthentication','pubkeyauthentication','maxauthtries','allowusers'))
result['firewall']=command(['sh','-c','command -v ufw >/dev/null && ufw status || command -v firewall-cmd >/dev/null && firewall-cmd --state || true'])[0]
result['filter_rules']=command(['iptables','-S'])[0][:10000]
nginx,code=command(['nginx','-T'])
result['nginx_exit']=code
result['nginx_relevant']='\n'.join(x for x in nginx.splitlines() if re.search(
    r'^\s*(?:server_name|listen|root|alias|location|proxy_pass|proxy_set_header|add_header|limit_req|limit_conn|client_max_body_size|ssl_protocols|access_log|error_log|autoindex|try_files|deny|allow|return|set_real_ip_from|real_ip_header)\b',x))[:24000]
cutoff=datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(hours=48)
counts=collections.Counter(); statuses=collections.Counter(); ips=collections.Counter()
attacks=collections.Counter(); attack_ips=collections.Counter(); examples=[]
logs=[]
pattern=re.compile(r'^(\S+) .*?\[([^\]]+)\] "(\S+) ([^"]*) HTTP/[^"]+" (\d{3}) (\S+)')
from urllib.parse import unquote,urlsplit
for p in sorted(pathlib.Path('/var/log/nginx').glob('*access*')):
    if not p.is_file() or p.stat().st_size>120*1024*1024: continue
    logs.append({'name':p.name,'bytes':p.stat().st_size})
    op=gzip.open if p.suffix=='.gz' else open
    try:
        with op(str(p),'rt',encoding='utf-8',errors='replace') as f:
            for line in f:
                m=pattern.match(line)
                if not m: continue
                ip,when,method,url,status,size=m.groups()
                try: t=datetime.datetime.strptime(when,'%d/%b/%Y:%H:%M:%S %z')
                except ValueError: continue
                if t<cutoff: continue
                statuses[status]+=1; ips[ip]+=1; counts['requests']+=1
                decoded=unquote(unquote(url)).lower()
                categories=[]
                if re.search(r'\.env|/\.git|wp-login|wp-admin|phpmyadmin|/actuator|/vendor/|/boaform|/cgi-bin|/config\.json',decoded): categories.append('common_sensitive_scan')
                if re.search(r'union[\s+]+select|sleep\s*\(|benchmark\s*\(|or[\s+]+1=1|information_schema',decoded): categories.append('sql_injection_attempt')
                if re.search(r'\.\./|/etc/passwd|%2e%2e|win\.ini',decoded): categories.append('path_traversal_attempt')
                if re.search(r'<script|onerror=|javascript:|%3cscript',decoded): categories.append('xss_attempt')
                if re.search(r'jndi:|\$\{|/bin/(sh|bash)|wget[\s+]|curl[\s+]|thinkphp|invokefunction|shell\.php',decoded): categories.append('rce_probe')
                for category in categories:
                    attacks[(category,status)]+=1; attack_ips[ip]+=1
                if categories and len(examples)<45:
                    path=urlsplit(url).path[:160]
                    path=re.sub(r'/(?:s|pickup)/[^/]+',r'/redacted-token',path)
                    examples.append({'time':t.isoformat(),'ip':ip,'method':method,'path':path,'status':int(status),'categories':categories})
    except (OSError,EOFError): counts['unreadable_logs']+=1
result['web48h']={'cutoff':cutoff.isoformat(),'counts':dict(counts),'status':dict(statuses),
    'top_ips':ips.most_common(15),'attack_ips':attack_ips.most_common(15),
    'categories':[{'kind':k[0],'status':k[1],'count':v} for k,v in attacks.items()],
    'examples':examples,'files':logs}
auth,code=command(['journalctl','-u','sshd','-u','ssh','--since','48 hours ago','--no-pager','-o','short-iso'])
ssh_counts=collections.Counter(); ssh_ips=collections.Counter(); accepted=[]
for line in auth.splitlines():
    for phrase in ('Failed password','Invalid user','Accepted password','Accepted publickey','authentication failure'):
        if phrase in line:
            ssh_counts[phrase]+=1
            match=re.search(r'from ([0-9a-fA-F:.]+)',line)
            if match: ssh_ips[match.group(1)]+=1
            if phrase.startswith('Accepted') and len(accepted)<25:
                accepted.append(re.sub(r'port \d+.*','',line)[:230])
result['ssh48h']={'counts':dict(ssh_counts),'ips':ssh_ips.most_common(15),'accepted':accepted}
result['dns_server']=command(['getent','ahostsv4','ntylxxgc.top'])[0][:1000]
result['https_local_check']=command(['curl','--noproxy','*','--resolve','ntylxxgc.top:443:127.0.0.1',
    '--head','--silent','--show-error','--max-time','10','https://ntylxxgc.top/sl/admin/'])[0][:4000]
result['download_files']=[{'name':p.name,'bytes':p.stat().st_size} for p in pathlib.Path('/opt/shanshang/downloads/current').glob('*') if p.is_file()]
setup=pathlib.Path('/opt/shanshang/downloads/current/MagicMirrorDual-Setup-1.0.3.exe')
if setup.exists(): result['setup_sha256']=hashlib.sha256(setup.read_bytes()).hexdigest()
app_log=pathlib.Path('/var/lib/shanshang/logs/server.jsonl')
result['application_log']={'exists':app_log.exists()}
if app_log.exists():
    counter=collections.Counter(); codes=collections.Counter()
    for line in collections.deque(app_log.open('r',encoding='utf-8',errors='replace'),maxlen=80000):
        try: entry=json.loads(line)
        except ValueError: continue
        url=entry.get('req',{}).get('url','')
        if re.search(r'/(?:s|consumer/pickup)/[A-Za-z0-9_-]{16,}',url): counter['requests_with_url_tokens']+=1
        status=entry.get('res',{}).get('statusCode')
        if isinstance(status,int): codes[status]+=1
    result['application_log'].update({'last_lines_limit':80000,'token_path_counts':dict(counter),'status_counts':dict(codes)})
proc,_=command(['ps','-eo','user,pid,ppid,pcpu,pmem,comm','--sort=-pcpu'])
result['processes']=proc[:10000]
result['recent_temp']=[]
for base in ('/tmp','/var/tmp','/dev/shm'):
    for p in pathlib.Path(base).iterdir():
        try:
            s=p.stat()
            if p.is_file() and s.st_mtime>cutoff.timestamp():
                result['recent_temp'].append({'path':str(p),'mode':oct(s.st_mode&0o777),'bytes':s.st_size})
        except OSError: pass
result['config_permissions']=[]
for p in (pathlib.Path('/opt/shanshang/shared/.env'),pathlib.Path('/opt/shanshang/shared/data'),current/'server.env'):
    if p.exists():
        s=p.stat(); result['config_permissions'].append({'path':str(p),'mode':oct(s.st_mode&0o777),'uid':s.st_uid})
print(json.dumps(result,ensure_ascii=False))
'''


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("host", "dependencies", "validate", "exposure", "sources"))
    parser.add_argument("--host", default="root@47.100.226.164")
    parser.add_argument("--bind-address", default="192.168.31.93")
    args = parser.parse_args()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    (ROOT / "logs").mkdir(exist_ok=True)
    logging.basicConfig(level=logging.INFO, handlers=[
        logging.FileHandler(ROOT / f"logs/security-audit-{datetime.now():%Y%m%d-%H%M%S}.log", encoding="utf-8"),
        logging.StreamHandler(),
    ])
    if args.action == "host":
        command = ["ssh", "-b", args.bind_address, "-o", "BatchMode=yes",
                   "-o", "ConnectTimeout=15", args.host, "python3 -"]
        result = subprocess.run(command, input=REMOTE.encode("utf-8"),
                                capture_output=True, timeout=100)
        if result.returncode:
            logging.error("只读主机取证失败: %s", result.stderr.decode("utf-8", "replace")[:1500])
            result.check_returncode()
        parsed = json.loads(result.stdout)
        (OUTPUT / "host-evidence.json").write_text(
            json.dumps(parsed, ensure_ascii=False, indent=2), encoding="utf-8")
        logging.info("只读主机证据已保存，未执行攻击请求")
    elif args.action == "dependencies":
        npm = shutil.which("npm.cmd") or shutil.which("npm")
        if not npm:
            raise RuntimeError("未找到npm")
        for name in ("server", "admin", "device"):
            result = subprocess.run(
                [npm, "audit", "--json", "--package-lock-only", "--registry=https://registry.npmjs.org"],
                cwd=ROOT / f"apps/{name}", capture_output=True, timeout=90,
            )
            parsed = json.loads(result.stdout)
            (OUTPUT / f"dependencies-{name}.json").write_text(
                json.dumps(parsed, ensure_ascii=False, indent=2), encoding="utf-8")
            logging.info("%s依赖审查退出码%s，详情已保存", name, result.returncode)
    elif args.action == "sources":
        urls = (
            ("advisory-entity.json", "https://api.github.com/advisories/GHSA-m7jm-9gc2-mpf2"),
            ("advisory-dos.json", "https://api.github.com/advisories/GHSA-8gc5-j5rx-235r"),
            ("owasp-dos.md", "https://raw.githubusercontent.com/OWASP/CheatSheetSeries/master/cheatsheets/Denial_of_Service_Cheat_Sheet.md"),
            ("electron-security.md", "https://raw.githubusercontent.com/electron/electron/main/docs/tutorial/security.md"),
        )
        for filename, url in urls:
            with urlopen(Request(url, headers={"User-Agent": "ShanshangSecurityAudit/1.0"}), timeout=30) as response:
                (OUTPUT / filename).write_bytes(response.read())
            logging.info("取得官方来源 %s", filename)
    elif args.action == "exposure":
        results = []
        for port in (22, 80, 443, 8888, 8300):
            try:
                with socket.create_connection(("47.100.226.164", port), timeout=3):
                    results.append({"port": port, "reachable": True})
            except OSError:
                results.append({"port": port, "reachable": False})
        for url in (
            "https://ntylxxgc.top/sl/admin/", "https://ntylxxgc.top/mc/",
            "https://ntylxxgc.top/sl/api/health",
            "https://ntylxxgc.top/sl/api/admin/merchants",
            "https://ntylxxgc.top/sl/api/merchant/points",
            "https://ntylxxgc.top/sl/api/device/status",
            "https://ntylxxgc.top/.env", "https://ntylxxgc.top/.git/HEAD",
            "https://ntylxxgc.top/sl/admin/.env", "https://ntylxxgc.top/mc/.env",
            "http://47.100.226.164/mc/download/", "http://47.100.226.164:8888/",
        ):
            try:
                response = urlopen(Request(url, method="HEAD"), timeout=10)
            except HTTPError as error:
                response = error
            except (URLError, OSError) as error:
                results.append({"url": url, "error": type(error).__name__})
                continue
            with response:
                results.append({"url": url, "status": response.status,
                                "final_url": response.url,
                                "headers": {k: v for k, v in response.headers.items()
                                            if k.lower() not in ("set-cookie",)}})
        (OUTPUT / "exposure.json").write_text(
            json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
        logging.info("少量HEAD与五端口连通性检查已保存；未读取业务数据")
    else:
        node = shutil.which("node")
        if not node:
            raise RuntimeError("未找到Node")
        result = subprocess.run([node, str(ROOT / "scripts/security_validation.mjs")],
                                cwd=ROOT, capture_output=True, timeout=100)
        destination = OUTPUT / "local-validation.txt"
        destination.write_bytes(result.stdout + result.stderr)
        logging.info("隔离验证退出码%s", result.returncode)
        result.check_returncode()
    logging.info("证据目录: %s", OUTPUT)


if __name__ == "__main__":
    main()
