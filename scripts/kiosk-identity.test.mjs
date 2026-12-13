import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const moduleUrl = new URL('../../magicmirror-dual/electron/shanshang-identity.mjs', import.meta.url);
const api = await import(moduleUrl.href).catch(() => null);

async function directory(t) {
  const value = await fs.mkdtemp(path.join(os.tmpdir(), 'shanshang-kiosk-'));
  t.after(() => fs.rm(value, { recursive: true, force: true }));
  return value;
}
const machineId = 'a'.repeat(64);
const shellCode = 'AAAAAAAAAA';
const previous = { code: 'FIXED888', token: 'legacy-browser-secret-'.padEnd(43, 'z') };

test('原网页设备凭证迁入客户端，重启和更换来源后仍返回同一凭证', async t => {
  assert.ok(api, '应提供客户端持久身份模块');
  const dir = await directory(t);
  const first = await api.loadKioskIdentity({ directory: dir, machineId, shellCode, previous });
  assert.equal(first.token, previous.token);
  const freshModule = await import(`${moduleUrl.href}?restart=${Date.now()}`);
  const second = await freshModule.loadKioskIdentity({ directory: dir, machineId, shellCode });
  assert.deepEqual(second, first);
  const third = await api.loadKioskIdentity({ directory: dir, machineId, shellCode,
    previous: { ...previous, token: 'other-secret'.padEnd(43, 'k') } });
  assert.deepEqual(third, first, '浏览器换地址产生的身份不能覆盖本机身份');
});

test('新广告机预先保存随机凭证，硬件身份不同则不继承复制来的身份', async t => {
  assert.ok(api, '应提供客户端持久身份模块');
  const dir = await directory(t);
  const first = await api.loadKioskIdentity({ directory: dir, machineId, shellCode });
  assert.match(first.token, /^[A-Za-z0-9_-]{43,128}$/);
  const second = await api.loadKioskIdentity({ directory: dir, machineId: 'b'.repeat(64),
    shellCode: 'BBBBBBBBBB', previous: { code: 'FIXED888', token: first.token } });
  assert.notEqual(second.token, first.token);
});

test('原厂页面、外部站点及伪装网址不能访问闪裳设备凭证', () => {
  assert.ok(api, '应提供客户端持久身份模块');
  for (const url of ['https://show.wuxianhuanjing.com/', 'https://ntylxxgc.top.evil.test/mc/',
    'https://evil.test/?url=https://ntylxxgc.top/mc/', 'http://127.0.0.1/mc/']) {
    assert.equal(api.isPlatformIdentityOrigin(url), false);
  }
  assert.equal(api.isPlatformIdentityOrigin('https://ntylxxgc.top/mc/?home=demo'), true);
  assert.equal(api.isPlatformIdentityOrigin('http://47.116.6.0/mc/'), false);
  assert.equal(api.isPlatformIdentityOrigin('http://47.100.226.164/mc/'), true);
  assert.equal(api.isPlatformIdentityOrigin('https://ntylxxgc.top/sl/admin/'), false);
});

test('历史闪裳地址迁到新服务器并保留参数，自定义和原厂地址保持原样', () => {
  assert.equal(typeof api.migratePlatformUrl, 'function', '应提供旧入口迁移');
  assert.equal(api.migratePlatformUrl('http://47.116.6.0/mc/?home=demo#selection'),
    'http://47.100.226.164/mc/?home=demo#selection');
  for (const value of ['https://show.wuxianhuanjing.com/', 'https://store.example/mc/',
    'http://47.116.6.0/other/', 'http://47.100.226.164/mc/']) {
    assert.equal(api.migratePlatformUrl(value), value);
  }
});
