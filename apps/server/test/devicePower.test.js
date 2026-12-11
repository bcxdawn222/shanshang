import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

const bearer = (token) => ({ authorization: `Bearer ${token}` });

async function registerDevice(app) {
  const r = await app.inject({ method: 'POST', url: '/api/device/register' });
  assert.equal(r.statusCode, 201);
  return r.json();
}

async function setup({ merchant = false } = {}) {
  const h = await makeApp();
  const admin = await loginAdmin(h.app);
  let m = null;
  if (merchant) {
    m = await registerMerchant(h.app);
    await approve(h.app, admin, m.id);
  }
  const d = await registerDevice(h.app);
  const bound = await h.app.inject({
    method: 'POST', url: '/api/admin/devices/bind', headers: { cookie: admin },
    payload: { code: d.code, name: '1 号机', ...(m ? { merchantId: m.id } : {}) },
  });
  assert.equal(bound.statusCode, 200);
  const id = bound.json().device.id;
  const req = (method, url, cookie, payload) => h.app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload !== undefined ? { payload } : {}) });
  const heartbeat = (token = d.token) => h.app.inject({ method: 'POST', url: '/api/device/heartbeat', headers: bearer(token) });
  const ack = (payload, token = d.token) => h.app.inject({ method: 'POST', url: '/api/device/power/ack', headers: bearer(token), payload });
  return { h, admin, m, d, id, req, heartbeat, ack };
}

test('远程关机：心跳领取、执行前回报，之后不再下发，并写审计', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  assert.equal((await s.heartbeat()).json().powerCommand, null);

  const sent = await s.req('POST', `/api/admin/devices/${s.id}/power`, s.admin, { action: 'shutdown' });
  assert.equal(sent.statusCode, 200);
  const cmd = sent.json().command;
  assert.equal(cmd.action, 'shutdown');
  assert.equal(cmd.status, 'pending');
  assert.equal(cmd.source, 'admin');
  assert.equal(cmd.expiresAt - cmd.createdAt, 120_000);

  const hb = (await s.heartbeat()).json();
  assert.deepEqual(hb.powerCommand, { id: cmd.id, action: 'shutdown', expiresAt: cmd.expiresAt });
  const delivered = (await s.req('GET', `/api/admin/devices/${s.id}/power`, s.admin)).json().command;
  assert.ok(delivered.deliveredAt);

  assert.equal((await s.ack({ id: cmd.id, status: 'executing' })).statusCode, 200);
  assert.equal((await s.ack({ id: cmd.id, status: 'executing' })).json().replay, true);
  assert.equal((await s.heartbeat()).json().powerCommand, null);
  assert.equal((await s.req('GET', `/api/admin/devices/${s.id}/power`, s.admin)).json().command.status, 'executing');

  const logs = s.h.db.prepare("SELECT detail FROM audit_log WHERE action='device.power_command'").pluck().all();
  assert.equal(logs.length, 1);
  assert.equal(JSON.parse(logs[0]).action, 'shutdown');
});

test('指令 2 分钟过期：不再下发，设备回报被拒绝，后台显示已过期', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  const cmd = (await s.req('POST', `/api/admin/devices/${s.id}/power`, s.admin, { action: 'restart' })).json().command;
  s.h.advance(120_001);
  assert.equal((await s.heartbeat()).json().powerCommand, null);
  const late = await s.ack({ id: cmd.id, status: 'executing' });
  assert.equal(late.statusCode, 409);
  assert.match(late.body, /POWER_COMMAND_EXPIRED/);
  assert.equal((await s.req('GET', `/api/admin/devices/${s.id}/power`, s.admin)).json().command.status, 'expired');
});

test('新指令作废旧指令；执行失败可回报原因', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  const first = (await s.req('POST', `/api/admin/devices/${s.id}/power`, s.admin, { action: 'shutdown' })).json().command;
  const second = (await s.req('POST', `/api/admin/devices/${s.id}/power`, s.admin, { action: 'restart' })).json().command;
  assert.equal((await s.heartbeat()).json().powerCommand.id, second.id);
  const stale = await s.ack({ id: first.id, status: 'executing' });
  assert.equal(stale.statusCode, 409);

  assert.equal((await s.ack({ id: second.id, status: 'failed', reason: 'UNSUPPORTED' })).statusCode, 200);
  const view = (await s.req('GET', `/api/admin/devices/${s.id}/power`, s.admin)).json().command;
  assert.equal(view.status, 'failed');
  assert.equal(view.reason, 'UNSUPPORTED');

  const third = (await s.req('POST', `/api/admin/devices/${s.id}/power`, s.admin, { action: 'restart' })).json().command;
  assert.equal((await s.ack({ id: third.id, status: 'executing' })).statusCode, 200);
  assert.equal((await s.ack({ id: third.id, status: 'failed', reason: 'EXEC_FAILED' })).statusCode, 200);
  assert.equal((await s.ack({ id: third.id, status: 'executing' })).statusCode, 409);
});

test('参数校验、未绑定设备与其他设备的指令', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  for (const payload of [{}, { action: 'poweroff' }, { action: 'shutdown', extra: 1 }])
    assert.equal((await s.req('POST', `/api/admin/devices/${s.id}/power`, s.admin, payload)).statusCode, 400);
  assert.equal((await s.req('POST', '/api/admin/devices/9999/power', s.admin, { action: 'shutdown' })).statusCode, 404);

  const pending = await registerDevice(s.h.app);
  const pendingId = s.h.db.prepare('SELECT id FROM device WHERE code=?').pluck().get(pending.code);
  assert.equal((await s.req('POST', `/api/admin/devices/${pendingId}/power`, s.admin, { action: 'shutdown' })).statusCode, 409);
  const pendingHb = (await s.heartbeat(pending.token)).json();
  assert.equal(pendingHb.powerCommand, null);
  assert.equal(pendingHb.powerOffAt, null);

  const cmd = (await s.req('POST', `/api/admin/devices/${s.id}/power`, s.admin, { action: 'shutdown' })).json().command;
  assert.equal((await s.ack({ id: cmd.id, status: 'executing' }, pending.token)).statusCode, 404);
  assert.equal((await s.ack({ id: 'pc_bad', status: 'executing' })).statusCode, 400);
  assert.equal((await s.ack({ id: cmd.id, status: 'done' })).statusCode, 400);

  // 删除待绑定设备不受指令表影响
  assert.equal((await s.req('DELETE', `/api/admin/devices/${pendingId}`, s.admin)).statusCode, 200);
});

test('定时关机：时间校验、心跳下发、清除，以及设备执行记录', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  for (const powerOffAt of ['24:00', '9:00', '22:60', 2200])
    assert.equal((await s.req('PUT', `/api/admin/devices/${s.id}/power-schedule`, s.admin, { powerOffAt })).statusCode, 400);

  const report = (payload) => s.h.app.inject({ method: 'POST', url: '/api/device/power/report', headers: bearer(s.d.token), payload });
  assert.equal((await report({ action: 'shutdown', status: 'executing' })).statusCode, 409);

  const saved = await s.req('PUT', `/api/admin/devices/${s.id}/power-schedule`, s.admin, { powerOffAt: '22:00' });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().powerOffAt, '22:00');
  assert.equal((await s.heartbeat()).json().powerOffAt, '22:00');
  const list = (await s.req('GET', '/api/admin/devices', s.admin)).json().items;
  assert.equal(list.find(x => x.id === s.id).powerOffAt, '22:00');

  assert.equal((await report({ action: 'shutdown', status: 'executing' })).statusCode, 200);
  const rec = (await s.req('GET', `/api/admin/devices/${s.id}/power`, s.admin)).json().command;
  assert.equal(rec.source, 'schedule');
  assert.equal(rec.status, 'executing');
  assert.equal((await s.heartbeat()).json().powerCommand, null);

  assert.equal((await s.req('PUT', `/api/admin/devices/${s.id}/power-schedule`, s.admin, { powerOffAt: null })).json().powerOffAt, null);
  assert.equal((await s.heartbeat()).json().powerOffAt, null);
  // 空字符串按清除处理（Fastify 会把 '' 转成 null）
  await s.req('PUT', `/api/admin/devices/${s.id}/power-schedule`, s.admin, { powerOffAt: '07:05' });
  assert.equal((await s.req('PUT', `/api/admin/devices/${s.id}/power-schedule`, s.admin, { powerOffAt: '' })).json().powerOffAt, null);
  assert.equal(s.h.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action='device.power_schedule'").pluck().get(), 4);
});

test('商家只能看到和操作自己的设备', async (t) => {
  const s = await setup({ merchant: true });
  t.after(() => s.h.close());
  await s.heartbeat();
  const mine = (await s.req('GET', '/api/merchant/devices', s.m.cookie)).json().items;
  assert.equal(mine.length, 1);
  assert.equal(mine[0].id, s.id);
  assert.equal(mine[0].online, true);
  assert.equal('merchantId' in mine[0], false);

  const sent = await s.req('POST', `/api/merchant/devices/${s.id}/power`, s.m.cookie, { action: 'restart' });
  assert.equal(sent.statusCode, 200);
  assert.equal(sent.json().command.source, 'merchant');
  assert.equal((await s.heartbeat()).json().powerCommand.action, 'restart');
  assert.equal((await s.req('PUT', `/api/merchant/devices/${s.id}/power-schedule`, s.m.cookie, { powerOffAt: '21:30' })).json().powerOffAt, '21:30');

  // 另一个商家：看不到、也操作不了
  const other = await registerMerchant(s.h.app, { username: 'shop02', brandName: '别家' });
  await approve(s.h.app, s.admin, other.id);
  assert.deepEqual((await s.req('GET', '/api/merchant/devices', other.cookie)).json().items, []);
  assert.equal((await s.req('POST', `/api/merchant/devices/${s.id}/power`, other.cookie, { action: 'shutdown' })).statusCode, 404);
  assert.equal((await s.req('GET', `/api/merchant/devices/${s.id}/power`, other.cookie)).statusCode, 404);
  assert.equal((await s.req('PUT', `/api/merchant/devices/${s.id}/power-schedule`, other.cookie, { powerOffAt: null })).statusCode, 404);
});

test('权限：未登录拒绝，商家不能调总后台接口，管理员不能调商家接口', async (t) => {
  const s = await setup({ merchant: true });
  t.after(() => s.h.close());
  assert.equal((await s.req('POST', `/api/admin/devices/${s.id}/power`, null, { action: 'shutdown' })).statusCode, 401);
  assert.equal((await s.req('GET', '/api/merchant/devices', null)).statusCode, 401);
  assert.equal((await s.req('POST', `/api/admin/devices/${s.id}/power`, s.m.cookie, { action: 'shutdown' })).statusCode, 403);
  assert.equal((await s.req('PUT', `/api/admin/devices/${s.id}/power-schedule`, s.m.cookie, { powerOffAt: '22:00' })).statusCode, 403);
  assert.equal((await s.req('GET', '/api/merchant/devices', s.admin)).statusCode, 403);
  assert.equal((await s.h.app.inject({ method: 'POST', url: '/api/device/power/ack', payload: { id: 'pc_aaaaaaaaaaaaaaaaaaaaaa', status: 'executing' } })).statusCode, 401);
});

// ---------- 每日休眠时段 ----------

test('设置休眠 21:00–08:00：心跳返回 sleepWindow，状态视图带上，审计同时记录两项', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  assert.equal((await s.heartbeat()).json().sleepWindow, null);
  const r = await s.req('PUT', `/api/admin/devices/${s.id}/power-schedule`, s.admin, { sleepWindow: { from: '21:00', to: '08:00' } });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json().sleepWindow, { from: '21:00', to: '08:00' });
  assert.equal(r.json().powerOffAt, null);
  assert.deepEqual((await s.heartbeat()).json().sleepWindow, { from: '21:00', to: '08:00' });
  assert.deepEqual((await s.req('GET', `/api/admin/devices/${s.id}/power`, s.admin)).json().sleepWindow, { from: '21:00', to: '08:00' });
  const log = JSON.parse(s.h.db.prepare("SELECT detail FROM audit_log WHERE action='device.power_schedule' ORDER BY id DESC").pluck().get());
  assert.deepEqual({ powerOffAt: log.powerOffAt, sleepWindow: log.sleepWindow }, { powerOffAt: null, sleepWindow: { from: '21:00', to: '08:00' } });

  const off = await s.req('PUT', `/api/admin/devices/${s.id}/power-schedule`, s.admin, { sleepWindow: null });
  assert.equal(off.json().sleepWindow, null);
  assert.equal((await s.heartbeat()).json().sleepWindow, null);
});

test('from==to、只给一项、格式错误 → 400 SLEEP_WINDOW_INVALID；空 body 400', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  for (const sleepWindow of [{ from: '21:00', to: '21:00' }, { from: '21:00' }, { to: '08:00' }, { from: '24:00', to: '08:00' }, { from: '9:00', to: '18:00' }, { from: '21:00', to: '08:00', x: 1 }]) {
    const r = await s.req('PUT', `/api/admin/devices/${s.id}/power-schedule`, s.admin, { sleepWindow });
    assert.equal(r.statusCode, 400, JSON.stringify(sleepWindow));
    assert.equal(r.json().error.code, 'SLEEP_WINDOW_INVALID', JSON.stringify(sleepWindow));
  }
  assert.equal((await s.req('PUT', `/api/admin/devices/${s.id}/power-schedule`, s.admin, {})).statusCode, 400);
  const ok = await s.req('PUT', `/api/admin/devices/${s.id}/power-schedule`, s.admin, { sleepWindow: { from: '12:00', to: '13:30' } });
  assert.deepEqual(ok.json().sleepWindow, { from: '12:00', to: '13:30' });
});

test('只改 sleepWindow 不影响 powerOffAt；只改 powerOffAt 不影响 sleepWindow', async (t) => {
  const s = await setup();
  t.after(() => s.h.close());
  const url = `/api/admin/devices/${s.id}/power-schedule`;
  await s.req('PUT', url, s.admin, { powerOffAt: '22:30' });
  const a = (await s.req('PUT', url, s.admin, { sleepWindow: { from: '21:00', to: '08:00' } })).json();
  assert.equal(a.powerOffAt, '22:30');
  const b = (await s.req('PUT', url, s.admin, { powerOffAt: null })).json();
  assert.equal(b.powerOffAt, null);
  assert.deepEqual(b.sleepWindow, { from: '21:00', to: '08:00' });
  const both = (await s.req('PUT', url, s.admin, { powerOffAt: '23:00', sleepWindow: null })).json();
  assert.deepEqual({ p: both.powerOffAt, w: both.sleepWindow }, { p: '23:00', w: null });
});

test('商家只能设自己的设备休眠，别人的设备 404；商家设备列表带 sleepWindow', async (t) => {
  const s = await setup({ merchant: true });
  t.after(() => s.h.close());
  const mine = await s.req('PUT', `/api/merchant/devices/${s.id}/power-schedule`, s.m.cookie, { sleepWindow: { from: '21:00', to: '08:00' } });
  assert.equal(mine.statusCode, 200, mine.body);
  const list = (await s.req('GET', '/api/merchant/devices', s.m.cookie)).json().items;
  assert.deepEqual(list[0].sleepWindow, { from: '21:00', to: '08:00' });

  const other = await registerMerchant(s.h.app, { username: 'shop02', brandName: '别家' });
  await approve(s.h.app, s.admin, other.id);
  const r = await s.req('PUT', `/api/merchant/devices/${s.id}/power-schedule`, other.cookie, { sleepWindow: { from: '20:00', to: '08:00' } });
  assert.equal(r.statusCode, 404);
  assert.deepEqual((await s.heartbeat()).json().sleepWindow, { from: '21:00', to: '08:00' });
});
