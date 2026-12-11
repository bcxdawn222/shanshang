"""本地打开已恢复原版的真实前端；商品只读，禁止云生成和生产写入。"""
import argparse
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
import mimetypes
from pathlib import Path
import subprocess
import tarfile
from urllib.parse import urlsplit

from verify_device_release import build_public_opener

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=18320)
    args = parser.parse_args()
    logs = ROOT / 'logs'
    logs.mkdir(exist_ok=True)
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(message)s', handlers=[
        logging.FileHandler(logs / f'original-web-preview-{datetime.now():%Y%m%d-%H%M%S}.log', encoding='utf-8'), logging.StreamHandler()])
    files: dict[str, bytes] = {}
    original = ROOT / 'deploy/out/device-20261113-061908-home-settings-only.tar.gz'
    with tarfile.open(original) as archive:
        for item in archive.getmembers():
            if item.isfile() and item.name.startswith('device/'):
                files[item.name[len('device/'):]] = archive.extractfile(item).read()
    # deviceGarments会推动到期上架；预览只用等价SELECT，绝不调用其写入部分。
    remote = r'''
cd /opt/shanshang/current
node --input-type=module <<'JS'
import Database from './server/node_modules/better-sqlite3/lib/index.js';
import {loadDicts} from './server/src/lib/garments.js';
import {getPointsConfig,toMilli} from './server/src/lib/points.js';
import {collectionKey} from './server/src/merchandising/catalog.ts';
const db=new Database('/var/lib/shanshang/shanshang.db',{readonly:true});
try {
 const device=db.prepare('SELECT merchant_id,status FROM device WHERE id=6').get();
 if(!device||device.status!=='bound')throw new Error('原设备未绑定，停止预览');
 const dicts=loadDicts(db), name=id=>dicts.get(id)?.name??'';
 const rows=db.prepare(`SELECT g.*,m.brand_name,m.shop_location merchant_location FROM garment g
 JOIN account a ON a.id=g.merchant_id JOIN merchant m ON m.account_id=g.merchant_id
 WHERE g.deleted_at IS NULL AND g.placement='display' AND g.status='ready' AND g.available_at<=?
 AND a.status='approved' AND m.balance_milli>=? AND (? IS NULL OR g.merchant_id=?)
 ORDER BY g.merchant_id,g.id`).all(Date.now(),toMilli(getPointsConfig(db).hideThreshold),device.merchant_id,device.merchant_id);
 console.log(JSON.stringify({items:rows.map(g=>({id:g.id,merchantId:g.merchant_id,brandName:g.brand_name,title:g.title,
 gender:g.gender,setType:g.set_type,collectionKey:collectionKey(g),category:name(g.category_id),color:name(g.color_id),
 scenes:JSON.parse(g.scene_ids).map(name).filter(Boolean),discountText:g.discount_text,
 shopLocation:g.shop_location||g.merchant_location,imagePath:'media/'+g.image_key,
 tryonReferencePath:g.tryon_reference_key?'media/'+g.tryon_reference_key:null,xmaxUrl:null}))}));
}finally{db.close()}
JS
'''
    result = subprocess.run(['ssh','-o','BatchMode=yes','-o','ConnectTimeout=15','-o','BindAddress=192.168.31.93',
                             'root@47.100.226.164','bash -s'], input=remote.encode('utf-8'), capture_output=True)
    if result.stderr: logging.info('只读读取：%s',result.stderr.decode('utf-8',errors='replace'))
    result.check_returncode()
    garments = result.stdout.strip()
    if not garments.startswith(b'{"items":'): raise RuntimeError('未收到商品只读快照')
    opener = build_public_opener('192.168.31.93', direct=True)

    class Preview(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *values: object) -> None:
            logging.info(fmt, *values)

        def send(self, content: bytes, mime: str = 'application/json', status: int = 200) -> None:
            self.send_response(status)
            self.send_header('Content-Type', mime)
            self.send_header('Content-Length', str(len(content)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(content)

        def do_GET(self) -> None:
            path = urlsplit(self.path).path
            if path=='/preview':
                frame_src = '/mc/?home=demo' if urlsplit(self.path).query=='original=1' else 'http://127.0.0.1:15190/?home=demo'
                self.send(('''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>闪裳Live · 原版网页预览</title>
<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#dce1e6}iframe{position:absolute;left:0;top:0;width:1080px;height:1920px;border:0;transform-origin:0 0}</style>
<iframe src="__FRAME_SRC__" allow="camera" title="1080×1920原版设备界面"></iframe>
<script>const f=document.querySelector('iframe');function resize(){const s=Math.min(innerWidth/1080,innerHeight/1920);f.style.transform='scale('+s+')';f.style.left=(innerWidth-1080*s)/2+'px'}addEventListener('resize',resize);resize()</script></html>''').replace('__FRAME_SRC__',frame_src).encode('utf-8'),'text/html')
                return
            endpoint = path.split('/api/',1)[1] if '/api/' in path else None
            if endpoint:
                if endpoint.startswith('media/'):
                    try:
                        with opener.open('http://47.100.226.164/sl/api/'+endpoint, timeout=20) as response:
                            self.send(response.read(), response.headers.get_content_type())
                    except OSError:
                        logging.exception('只读图片读取失败')
                        self.send(b'', 'text/plain', 502)
                    return
                responses: dict[str, bytes] = {
                    'device/status': b'{"code":"PREVIEW1","status":"bound","merchantId":2,"background":"white"}',
                    'device/config': json.dumps({'platformName':'闪裳Live','background':'white','idleMinutes':60,'tryonMaxMinutes':1},ensure_ascii=False).encode('utf-8'),
                    'device/garments': garments, 'device/hot': garments,
                    'device/playlist': b'{"items":[],"version":"local-original"}', 'device/fun/config': b'{}',
                    'device/consumer-catalog': b'{"online":[],"characters":[],"paymentAvailable":false,"onlineEnabled":false,"characterEnabled":false,"accessMode":{"online":"disabled","character":"disabled"}}',
                }
                if endpoint=='auth/me': self.send(b'{}',status=401)
                elif endpoint in responses: self.send(responses[endpoint])
                else: self.send(b'{"error":{"message":"Local preview only"}}',status=404)
                return
            key = path.removeprefix('/mc/').removeprefix('/') or 'index.html'
            if key in files:
                mime = 'text/javascript' if key.endswith('.js') else mimetypes.guess_type(key)[0] or 'application/octet-stream'
                self.send(files[key], mime)
            else: self.send(b'', 'text/plain', 404)

        def do_POST(self) -> None:
            self.rfile.read(int(self.headers.get('Content-Length','0')))
            endpoint = urlsplit(self.path).path.split('/api/',1)[-1]
            if endpoint=='device/register': self.send(b'{"code":"PREVIEW1","token":"local-preview-only"}',status=201)
            elif endpoint=='device/xmax-key':
                self.send(json.dumps({'error':{'message':'本地界面预览，不连接付费生成'}},ensure_ascii=False).encode('utf-8'),status=503)
            elif endpoint in ('device/heartbeat','device/events','device/tryon/segments','device/tryon/error'):
                self.send(b'{"ok":true}')
            else: self.send(b'{}',status=404)

    server = ThreadingHTTPServer(('127.0.0.1',args.port), Preview)
    logging.info('原版网页已就绪 http://127.0.0.1:%s/mc/?home=demo；原包静态前端，商品只读，云生成禁用',args.port)
    server.serve_forever()


if __name__=='__main__':
    main()
