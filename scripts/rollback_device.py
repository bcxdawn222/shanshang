"""回退到已保留的设备前端；校验原包，不回退数据库或重启后端。"""
import argparse
from datetime import datetime
import hashlib
import ipaddress
import json
import logging
from pathlib import Path, PurePosixPath
import re
import subprocess
import tarfile

from deploy_admin import EntryAssets
from verify_device_release import build_public_opener, read_public_resource
import urllib.request

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('host')
    parser.add_argument('--expected-release', required=True)
    parser.add_argument('--target-release', required=True)
    parser.add_argument('--archive', required=True, type=Path)
    parser.add_argument('--bind-address', type=ipaddress.ip_address)
    args = parser.parse_args()
    for value in (args.expected_release, args.target_release):
        if not re.fullmatch(r'[a-zA-Z0-9_.-]+', value): parser.error('无效的版本名')
    if not re.fullmatch(r'[a-zA-Z0-9_.@-]+', args.host): parser.error('无效的SSH主机')
    logs = ROOT / 'logs'
    logs.mkdir(exist_ok=True)
    log = logs / f'rollback-device-{datetime.now():%Y%m%d-%H%M%S}.log'
    logging.basicConfig(level=logging.INFO, handlers=[logging.FileHandler(log, encoding='utf-8'), logging.StreamHandler()])
    files: dict[str, str] = {}
    with tarfile.open(args.archive) as archive:
        index = archive.extractfile('device/index.html').read()
        for member in archive.getmembers():
            if member.isfile() and member.name.startswith('device/'):
                relative = member.name[len('device/'):]
                if '..' in PurePosixPath(relative).parts: raise ValueError('原包路径不合法')
                files[relative] = hashlib.sha256(archive.extractfile(member).read()).hexdigest()
    if not files: raise ValueError('缺少原版设备文件')
    payload = json.dumps({'expected': args.expected_release, 'target': args.target_release, 'files': files})
    remote = r'''
import hashlib,json,os,pathlib,subprocess,urllib.request
p=json.loads(__PAYLOAD__)
base=pathlib.Path('/opt/shanshang/releases')
current=pathlib.Path('/opt/shanshang/current')
previous=current.resolve()
target=(base/p['target']).resolve(strict=True)
assert previous==base/p['expected'], str(previous)
assert target.parent==base and target!=previous, str(target)
def hashes(folder):
    return {f.relative_to(folder).as_posix():hashlib.sha256(f.read_bytes()).hexdigest() for f in folder.rglob('*') if f.is_file()}
assert hashes(target/'device')==p['files'], '原包与服务器原版资源不一致'
assert hashes(previous/'admin')==hashes(target/'admin'), '管理台版本不一致，拒绝改变管理台'
assert hashes(previous/'server')==hashes(target/'server'), '后端文件不一致，拒绝切换'
pid=subprocess.check_output(['systemctl','show','shanshang','-p','MainPID','--value'])
assert subprocess.check_output(['systemctl','is-active','shanshang']).strip()==b'active'
temporary=current.with_name('current.rollback-'+p['target'])
assert not temporary.exists() and not temporary.is_symlink()
temporary.symlink_to(target)
os.replace(temporary,current)
assert current.resolve()==target
assert subprocess.check_output(['systemctl','show','shanshang','-p','MainPID','--value'])==pid
assert json.load(urllib.request.urlopen('http://127.0.0.1:8300/api/health'))['ok'] is True
assert hashlib.sha256(urllib.request.urlopen('http://127.0.0.1/mc/').read()).hexdigest()==p['files']['index.html']
print('RESTORED',target)
print('PASS 原包资源、后台一致、后端PID未变、健康与本机首页；未操作数据库')
'''.replace('__PAYLOAD__', repr(payload))
    network = ['-o', f'BindAddress={args.bind_address}'] if args.bind_address else []
    result = subprocess.run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', *network, args.host, 'python3 -'],
                            input=remote.encode('utf-8'), capture_output=True)
    logging.info('%s\n%s', result.stdout.decode('utf-8', errors='replace'), result.stderr.decode('utf-8', errors='replace'))
    result.check_returncode()
    urllib.request.install_opener(build_public_opener(str(args.bind_address) if args.bind_address else None, direct=True))
    origin = 'http://' + args.host.rsplit('@', 1)[-1]
    body, _ = read_public_resource(origin + '/mc/')
    if body != index: raise RuntimeError('公网首页与原版不一致；已切回原版，请继续核对传输')
    entries = EntryAssets(); entries.feed(index.decode('utf-8'))
    for resource in entries.urls:
        relative = resource.removeprefix('/mc/')
        body, _ = read_public_resource(origin + resource)
        if hashlib.sha256(body).hexdigest() != files[relative]: raise RuntimeError('原版入口资源校验失败')
    logging.info('PASS 公网原版HTML及入口脚本/样式哈希；目标版本 %s；日志 %s', args.target_release, log)


if __name__ == '__main__':
    main()
