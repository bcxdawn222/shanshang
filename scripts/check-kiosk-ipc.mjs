import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const { _electron } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const directory = path.join(root, 'logs', `kiosk-ipc-${Date.now()}`);
const checkDock = process.env.KIOSK_DOCK === '1';
fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(path.join(directory, 'magicmirror-kiosk.config.json'), JSON.stringify({
  startUrl: 'http://offline.test/mc/', activation: false, autoLaunch: false, kiosk: false,
  apps: [{ id: 'ours', name: '隔离验证', url: 'http://offline.test/mc/' }], switcher: { enabled: checkDock },
}));
const executablePath = path.resolve(root, '../magicmirror-dual/dist-pack/win-unpacked/MagicMirrorDual.exe');
const previous = { code: 'UITEST88', token: 'legacy-test-device-token-'.padEnd(43, 'x') };
const client = path.resolve(root, '../magicmirror-dual');
const version = JSON.parse(fs.readFileSync(path.join(client, 'package.json'), 'utf8')).version;
const fromSource = process.env.KIOSK_SOURCE === '1';
const proxyCalls = [];
const proxy = http.createServer((request, response) => {
  proxyCalls.push(request.url);
  response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><html><body>Offline test</body></html>');
});
proxy.on('connect', (request, socket) => { proxyCalls.push(request.url); socket.destroy(); });
await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
let first;
try {
if (checkDock) {
  const app = await _electron.launch({
    executablePath, args: [`--proxy-server=http://127.0.0.1:${proxy.address().port}`],
    env: { ...process.env, MAGICMIRROR_USER_DATA: directory, MAGICMIRROR_DEV_SKIP_NETWORK: '1',
      MAGICMIRROR_DEV_NO_UPDATE: '1', MAGICMIRROR_DEV_NO_AUTO_LAUNCH: '1' },
  });
  try {
    const p = await app.waitForEvent('window', {
      predicate: page => page.url().endsWith('/switcher.html'), timeout: 15000,
    });
    const orb = p.locator('#orb');
    await orb.waitFor();
    const bounds = () => app.evaluate(({ BrowserWindow }) => {
      const ball = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/switcher.html'));
      return { area: ball.getParentWindow().getContentBounds(), ball: ball.getBounds() };
    });
    for (const side of ['right', 'left']) {
      const { area, ball } = await bounds();
      await p.evaluate(() => {
        document.querySelector('#orb').addEventListener('pointerdown', e => {
          window.testPointer = { id: e.pointerId, x: e.screenX, y: e.screenY };
        }, { once: true });
      });
      const box = await orb.boundingBox();
      await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await p.mouse.down();
      await p.evaluate(dx => {
        const { id, x, y } = window.testPointer;
        const control = document.querySelector('#orb');
        for (const type of ['pointermove', 'pointerup']) {
          control.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'mouse',
            screenX: x + dx, screenY: y - 40 }));
        }
      }, side === 'right' ? area.x + area.width - ball.x : area.x - ball.x - ball.width);
      await p.mouse.up();
      await p.locator(`body[data-dock="${side}"]`).waitFor({ state: 'attached' });
      const dock = (await bounds()).ball;
      assert.equal(dock.width, 28);
      assert.equal(dock.x, side === 'left' ? area.x : area.x + area.width - dock.width);
      await p.getByRole('button', { name: '展开悬浮球' }).click();
      await p.locator('body:not([data-dock])').waitFor({ state: 'attached' });
      assert.equal((await bounds()).ball.width, 96);
    }
    const box = await orb.boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.mouse.down();
    await p.getByRole('dialog', { name: '切换换装应用' }).waitFor();
    await p.mouse.up();
    console.log('PASS Windows 客户端悬浮球：两侧收起、点击恢复、长按切换入口');
  } finally { await app.close(); }
} else {
for (let round = 0; round < 3; round++) {
  const eventLog = path.join(directory, `events-${round}.jsonl`);
  const app = await _electron.launch({
    executablePath: fromSource ? path.join(client, 'node_modules/electron/dist/electron.exe') : executablePath,
    args: [...(fromSource ? [client] : []), `--proxy-server=http://127.0.0.1:${proxy.address().port}`,
      '--proxy-bypass-list=<-loopback>'], timeout: 30000, env: {
    ...process.env, MAGICMIRROR_USER_DATA: directory, MAGICMIRROR_DEV_SKIP_NETWORK: '1',
    MAGICMIRROR_DEV_NO_UPDATE: '1', MAGICMIRROR_DEV_NO_AUTO_LAUNCH: '1', MAGICMIRROR_DEV_LOG: eventLog,
  } });
  try {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (fs.existsSync(eventLog) && fs.readFileSync(eventLog, 'utf8').includes('activate-done')) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(fs.existsSync(eventLog) && fs.readFileSync(eventLog, 'utf8').includes('activate-done'),
      '应用启动和页面初始加载必须完成');
    const savedConfig = JSON.parse(fs.readFileSync(path.join(directory, 'magicmirror-kiosk.config.json'), 'utf8'));
    assert.equal(savedConfig.autoLaunch, round < 2, '首次升级开启自启，后续明确关闭时保留选择');
    assert.equal(savedConfig.autoLaunchConfigured, true, '自启设置首次升级后保存');
    const autoLaunchEvent = fs.readFileSync(eventLog, 'utf8').split('\n').find(line => line.includes('auto-launch '));
    assert.ok(autoLaunchEvent, '记录实际准备应用的 Windows 自启设置');
    const autoLaunchSettings = JSON.parse(autoLaunchEvent.split('auto-launch ')[1]);
    assert.equal(autoLaunchSettings.openAtLogin, round < 2);
    assert.equal(autoLaunchSettings.openAsHidden, false);
    assert.deepEqual(autoLaunchSettings.args, []);
    if (round) {
      for (let attempt = 0; attempt < 150; attempt++) {
        const config = JSON.parse(fs.readFileSync(path.join(directory, 'magicmirror-kiosk.config.json'), 'utf8'));
        if (config.apps[0].url.startsWith('http://47.100.226.164/mc/')) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.ok(JSON.parse(fs.readFileSync(path.join(directory, 'magicmirror-kiosk.config.json'), 'utf8'))
        .apps[0].url.startsWith('http://47.100.226.164/mc/'), '旧配置应自动迁到新IP');
    }
    const result = await app.evaluate(async ({ app, BrowserWindow, session, webContents, ipcMain }, { round, previous }) => {
      for (const window of BrowserWindow.getAllWindows()) window.hide();
      const current = session.fromPartition('persist:magicmirror-app-ours');
      // 只返回隔离HTML，所有网络请求均被协议处理器接管。
      for (const scheme of ['http', 'https']) current.protocol.handle(scheme,
        () => new Response('<!doctype html><html><body>IPC test</body></html>',
          { headers: { 'Content-Type': 'text/html' } }));
      let contents;
      for (let attempt = 0; attempt < 40 && !contents; attempt++) {
        contents = webContents.getAllWebContents().find(item => item.session === current);
        if (!contents) await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!contents) throw new Error('业务页面未启动');
      if (!round) {
        await contents.loadURL('http://47.116.6.0/mc/');
        await contents.executeJavaScript(`localStorage.setItem('shanshang.device',${JSON.stringify(JSON.stringify(previous))})`);
        current.flushStorageData();
        const rejected = await contents.executeJavaScript(
          'window.MagicMirrorKiosk.getShanshangIdentity(null).then(()=>false,()=>true)');
        return { version: app.getVersion(), seeded: true, rejected };
      }
      await contents.loadURL('http://47.100.226.164/mc/');
      const powerApi = await contents.executeJavaScript('typeof window.MagicMirrorKiosk.shutdownWindowsComputer');
      const networkApis = await contents.executeJavaScript(`['getNetworkStatus','listWifiNetworks','connectWifi']
        .map(name => ({ name, type: typeof window.MagicMirrorKiosk[name] }))`);
      const networkHandlers = ['magicmirror:network-status','magicmirror:wifi-networks','magicmirror:connect-wifi']
        .map(name => ({ name, registered: typeof ipcMain._invokeHandlers.get(name) === 'function' }));
      const cameraHandlers = ['magicmirror:camera-status','magicmirror:set-camera-enabled']
        .map(name => ({ name, registered: typeof ipcMain._invokeHandlers.get(name) === 'function' }));
      // 只读查询本机摄像头状态，不调用开关
      const cameraStatus = await contents.executeJavaScript(
        'window.MagicMirrorKiosk.getCameraStatus().then(value => value, error => ({ error: error.message }))');
      const cameraSetter = await contents.executeJavaScript('typeof window.MagicMirrorKiosk.setCameraEnabled');
      if (powerApi !== 'function') throw new Error('打包客户端缺少关机接口');
      const source = ipcMain._invokeHandlers.get('magicmirror:shutdown-windows-computer')?.toString();
      if (!source) throw new Error('打包客户端未注册关机处理器');
      const identity = await contents.executeJavaScript(
        `window.MagicMirrorKiosk.getShanshangIdentity(${JSON.stringify(round ? null : previous)})`);
      await current.clearStorageData();
      await contents.loadURL('https://www.ntylxxgc.top/mc/');
      const afterClear = await contents.executeJavaScript('window.MagicMirrorKiosk.getShanshangIdentity(null)');
      await contents.loadURL('https://example.invalid/mc/');
      const rejected = await contents.executeJavaScript(
        'window.MagicMirrorKiosk.getShanshangIdentity(null).then(()=>false,()=>true)');
      return { version: app.getVersion(), identity, afterClear, rejected, powerApi, powerHandler: source, networkApis, networkHandlers,
        cameraHandlers, cameraStatus, cameraSetter };
    }, { round, previous });
    assert.equal(result.version, version);
    if (!round) {
      assert.equal(result.seeded, true);
      assert.equal(result.rejected, true, '旧IP不再允许读取本机秘密凭证');
      assert.equal(fs.existsSync(path.join(directory, 'shanshang-device-identity.json')), false);
      console.log('PASS seed: 只保存旧来源网页凭证，新版拒绝旧IP读取秘密凭证');
      continue;
    }
    assert.equal(result.identity.token, previous.token, '首轮迁入旧凭证，重启仍用同凭证');
    assert.equal(result.powerApi, 'function');
    assert.ok(result.networkApis.every(item => item.type === 'function'), '正式客户端提供网络状态、Wi-Fi搜索和连接桥接');
    assert.ok(result.networkHandlers.every(item => item.registered), '正式客户端注册三个本地网络处理器');
    assert.ok(result.cameraHandlers.every(item => item.registered), '正式客户端注册摄像头状态和开关处理器');
    assert.equal(result.cameraSetter, 'function');
    assert.equal(typeof result.cameraStatus.enabled, 'boolean', `摄像头状态查询失败：${result.cameraStatus.error}`);
    assert.ok(Array.isArray(result.cameraStatus.devices));
    // 打包处理器在隔离 VM 运行，系统执行函数只记录参数，绝不调用真实关机。
    const calls = [];
    const sandbox = { isConfiguredOrigin: () => true, process: { platform: 'win32' },
      execFileAsync: async (...args) => { calls.push(args); } };
    const handler = runInNewContext(`(${result.powerHandler})`, sandbox);
    const event = { sender: { getURL: () => 'http://47.100.226.164/mc/' } };
    assert.equal((await handler(event)).shutdown, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'shutdown.exe');
    assert.equal(calls[0][1].join(' '), '/s /t 0');
    assert.equal(calls[0][2].windowsHide, true);
    sandbox.isConfiguredOrigin = () => false;
    await assert.rejects(handler(event), /广告机页面/);
    assert.equal(calls.length, 1, '陌生来源不执行系统命令');
    assert.match(result.identity.shellCode, /^[A-F0-9]{10}$/);
    assert.deepEqual(result.afterClear, result.identity, '清网页数据并更换域名仍同身份');
    assert.equal(result.rejected, true, '陌生站点不能读取设备凭证');
    if (first) assert.deepEqual(result.identity, first, '关闭客户端重启仍保留同身份');
    first = result.identity;
    console.log(`PASS Electron round ${round}: 身份与来源校验、打包关机接口及隔离命令契约、三个Wi-Fi桥接及处理器；未真实关机或切换网络`);
  } finally {
    await app.close();
    if (round < 2) {
      const configPath = path.join(directory, 'magicmirror-kiosk.config.json');
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (!round) config.startUrl = config.apps[0].url = 'http://47.116.6.0/mc/?home=demo';
      else config.autoLaunch = false;
      fs.writeFileSync(configPath, JSON.stringify(config));
    }
  }
}
assert.ok(proxyCalls.every(url => !url.includes('47.116.6.0')), '旧IP迁移必须离线完成，不请求旧服务器');
assert.ok(fs.existsSync(path.join(directory, 'shanshang-device-identity.json')));
console.log(`PASS: ${fromSource ? '源码' : '打包'}客户端实际IPC与重启验证；代理隔离全部网络，没有连接生产API和Xmax`);
}
} finally {
  await new Promise(resolve => proxy.close(resolve));
  assert.equal(path.dirname(directory), path.join(root, 'logs'));
  await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
