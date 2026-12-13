import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setupPayment } from './rechargeHarness.ts';
export async function consumerFixture(t, env = {}) {
  const inviteCode = env.CONSUMER_CHARACTER_INVITE_CODE ?? 'fixture-role-code';
  const f = await setupPayment({ PUBLIC_BASE_URL: 'https://device.example.test/sl', CONSUMER_ONLINE_ENABLED: '1',
    CONSUMER_CHARACTER_ENABLED: '1', CONSUMER_CHARACTER_INVITE_CODE: inviteCode, ...env });
  t.after(() => f.close());
  const device = (await f.h.app.inject({ method: 'POST', url: '/api/device/register' })).json();
  const bind = await f.inject('POST', '/api/admin/devices/bind', f.admin, { code: device.code, name: '测试广告机', merchantId: f.merchant.id });
  assert.equal(bind.statusCode, 200, bind.body);
  const deviceId = bind.json().device.id;
  const rawCall = (method, url, payload, token = device.token) => f.h.app.inject({
    method, url: `/api/device/${url}`, headers: { authorization: `Bearer ${token}` }, payload,
  });
  const call = (method, url, payload, token) => rawCall(method, url,
    url === 'character-sessions' || (['consumer-orders', 'consumer-test-access'].includes(url) && payload?.kind === 'character')
      ? { inviteCode, ...payload } : payload, token);
  const online = await f.inject('POST', '/api/admin/online-styles', f.admin, {
    title: '线上款式', targetUrl: 'https://shop.example.test/product/123', enabled: true, sort: 0, deviceIds: [deviceId],
  });
  assert.equal(online.statusCode, 201, online.body);
  const character = await f.inject('POST', '/api/admin/characters', f.admin, {
    title: '未来角色', category: 'future', sourceNote: '测试授权素材', enabled: true, sort: 0, deviceIds: [deviceId],
  });
  assert.equal(character.statusCode, 201, character.body);
  // 目录元数据由管理接口创建；二进制上传另验，此处固定已就绪媒体边界。
  f.h.db.prepare("UPDATE online_style SET image_path='online/test.png'").run();
  f.h.db.prepare("UPDATE character_asset SET image_path='characters/test.png',xmax_url='https://cdn.example.test/character.png'").run();
  const ids = { online: online.json().id, character: character.json().id };
  async function create(kind = 'online', requestId = randomUUID()) {
    const response = await call('POST', 'consumer-orders', { requestId, kind, contentId: ids[kind] });
    assert.equal(response.statusCode, 201, response.body);
    return response.json().order;
  }
  async function paid(kind = 'online') {
    const order = await create(kind);
    const response = await f.notify(f.notification(order.orderNo));
    assert.equal(response.statusCode, 204, response.body);
    return (await call('GET', `consumer-orders/${order.orderNo}`)).json().order;
  }
  return { ...f, device, deviceId, call, rawCall, inviteCode, ids, createConsumer: create, paid };
}
