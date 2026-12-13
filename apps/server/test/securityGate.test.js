import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyPath } from '../src/security/gate.ts';
import { normalizeIp, parseCidr, matchesCidr } from '../src/security/ipRules.ts';
import { loginAdmin } from './helpers.js';
import { securityFixture } from './securityFixture.js';
import { createSecurity } from '../src/security/index.ts';
import { loadConfig } from '../src/config.js';

test('IP规范化与CIDR：IPv4网络、映射地址、IPv6仅/128', () => {
  assert.equal(normalizeIp('::ffff:192.0.2.1'), '192.0.2.1');
  assert.equal(normalizeIp('::ffff:c000:201'), '192.0.2.1');
  assert.equal(parseCidr('192.0.2.19/24').cidr, '192.0.2.0/24');
  assert.equal(matchesCidr('192.0.2.0/24', '::ffff:192.0.2.66'), true);
  assert.equal(matchesCidr('192.0.2.0/24', '192.0.3.66'), false);
  assert.equal(matchesCidr('2001:DB8:0:0::1/128', '2001:db8::1'), true);
  assert.equal(matchesCidr('::1/128', '0:0:0:0:0:0:0:1'), true);
  assert.ok(parseCidr('::1').cidr.length >= 9, '规范形式满足数据库最小长度');
  for (const invalid of ['192.0.2.1/33', 'bad', '1.2.3.4/2e1', '2001:db8::/64']) assert.throws(() => parseCidr(invalid));
  assert.equal(classifyPath('/api/device/heartbeat?x=1'), 'H');
  assert.equal(classifyPath('/api/device/garments/1/prepare-ref'), 'E');
  assert.equal(classifyPath('/api/consumer/recordings/abc'), 'C');
});
test('语音三端点含查询串归E组，邻近非法路径维持D组', () => {
  for (const suffix of ['', '?x=1', '/at_123/ack', '/at_123/speech', '/at_123/speech?x=1'])
    assert.equal(classifyPath(`/api/device/agent/turns${suffix}`), 'E');
  for (const suffix of ['/', 'extra', '/at_123', '/at_123/ack/extra', '/at_123/other'])
    assert.equal(classifyPath(`/api/device/agent/turns${suffix}`), 'D');
});
test('observe人工规则伪装404，off放行；白名单完全豁免', async t => {
  const h = await securityFixture(t), ip = '192.0.2.5';
  h.block(ip);
  for (const url of ['/api/admin/devices', '/api/device/garments']) {
    const res = await h.app.inject({ url, remoteAddress: ip });
    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.json(), { error: { code: 'NOT_FOUND', message: '接口不存在' } });
  }
  h.app.security.setMode('off');
  assert.equal((await h.app.inject({ url: '/api/device/garments', remoteAddress: ip })).statusCode, 401);
  h.app.security.setMode('observe');
  h.block(ip, { kind: 'allow' });
  assert.equal((await h.app.inject({ url: '/api/device/garments', remoteAddress: ip })).statusCode, 401);
  h.app.security.signals.emit({ signal: 'hp.path', ip });
  h.app.security.flush();
  assert.equal(h.app.security.score(ip), 0);
  assert.equal(h.db.prepare("SELECT action FROM security_event WHERE signal='hp.path'").get().action, 'skipped_allow');
});
test('活跃设备与管理员IP不自动封禁，已有规则跳过保护', async t => {
  const h = await securityFixture(t, { env: { SECURITY_MODE: 'enforce' } });
  const d = h.device(), ip = '192.0.2.6';
  await h.app.inject({ method: 'POST', url: '/api/device/heartbeat', remoteAddress: ip, headers: h.headers(d) });
  const rule = h.block(ip);
  assert.equal((await h.app.inject({ url: '/api/device/garments', remoteAddress: ip, headers: h.headers(d) })).statusCode, 200);
  h.app.security.signals.emit({ signal: 'hp.path', ip });
  h.app.security.flush();
  assert.equal(h.db.prepare('SELECT source FROM ip_rule WHERE id=?').get(rule.id).source, 'manual');
  assert.ok(h.db.prepare("SELECT 1 FROM security_event WHERE action='skipped_protected'").get());
  const cookie = await loginAdmin(h.app);
  await h.app.inject({ url: '/api/admin/devices', headers: { cookie }, remoteAddress: '192.0.2.7' });
  h.app.security.signals.emit({ signal: 'hp.path', ip: '192.0.2.7' });
  assert.equal(h.app.security.rules.activeBlock('192.0.2.7'), undefined);
  h.advance(2 * 3600_000);
  assert.equal(h.app.security.rules.isAdmin('192.0.2.7'), false);
});
test('H/C组不执行IP封禁，C组第31次404枚举返回429', async t => {
  const h = await securityFixture(t), ip = '192.0.2.8';
  h.block(ip);
  assert.equal((await h.app.inject({ method: 'POST', url: '/api/device/heartbeat', remoteAddress: ip })).statusCode, 401);
  assert.equal((await h.app.inject({ method: 'POST', url: '/api/device/register', remoteAddress: ip })).statusCode, 201);
  for (let i = 0; i < 30; i++)
    assert.equal((await h.app.inject({ url: `/s/missing-${i}`, remoteAddress: ip })).statusCode, 404);
  const limited = await h.app.inject({ url: '/api/consumer/pickup/missing', remoteAddress: ip });
  assert.equal(limited.statusCode, 429);
  assert.ok(Number(limited.headers['retry-after']) > 0);
  h.advance(60_000);
  assert.equal((await h.app.inject({ url: '/s/missing', remoteAddress: ip })).statusCode, 404);
});
test('自动封禁TTL递进且到期失效，清理后保留本进程30天内计次', async t => {
  const h = await securityFixture(t, { env: { SECURITY_MODE: 'enforce' } }), ip = '192.0.2.9';
  for (const ttl of [15 * 60_000, 60 * 60_000, 86400_000, 7 * 86400_000]) {
    h.app.security.signals.emit({ signal: 'hp.path', ip });
    assert.equal(h.app.security.rules.activeBlock(ip).expires_at - h.now(), ttl);
    h.advance(ttl);
    assert.equal(h.app.security.rules.activeBlock(ip), undefined);
    h.app.security.rules.purge();
  }
});
test('积分60进入软降级、100封禁；observe只记would_block', async t => {
  const h = await securityFixture(t), ip = '192.0.2.10';
  h.app.security.signals.emit({ signal: 'hp.path', ip });
  h.app.security.flush();
  assert.equal(h.app.security.rules.activeBlock(ip), undefined);
  assert.equal(h.db.prepare("SELECT action FROM security_event WHERE signal='hp.path'").get().action, 'would_block');
  h.app.security.setMode('enforce');
  const other = '192.0.2.11';
  for (let i = 0; i < 2; i++) h.app.security.signals.emit({ signal: 'rt.model', ip: other });
  const res = await h.app.inject({ method: 'POST', url: '/api/device/rt-token', remoteAddress: other });
  assert.equal(res.statusCode, 503);
  for (const path of ['turns', 'turns/at_test/ack', 'turns/at_test/speech?x=1']) {
    const blocked = await h.app.inject({ method: 'POST', url: `/api/device/agent/${path}`, remoteAddress: other });
    assert.equal(blocked.statusCode, 503);
    assert.deepEqual(blocked.json(), { success: false, code: 503, message: '实时渲染服务暂时不可用' });
  }
  assert.equal(h.app.security.rules.activeBlock(other), undefined);
  h.app.security.signals.emit({ signal: 'rt.forged', ip: other });
  assert.ok(h.app.security.rules.activeBlock(other));
});

test('重叠规则优先执行人工封禁，IPv6单地址可保存且缓存可重载', async t => {
  const h = await securityFixture(t);
  h.block('192.0.2.20', { source: 'auto', expires_at: h.now() + 600_000 });
  h.block('192.0.2.0/24');
  const ipv6 = h.block('::1');
  assert.equal(h.app.security.rules.activeBlock('192.0.2.20').source, 'manual');
  assert.equal(h.app.security.rules.activeBlock('::1').id, ipv6.id);
  h.app.security.rules.load();
  assert.equal(h.app.security.rules.activeBlock('::1').id, ipv6.id);
});

test('自动封禁次数在过期清理和重新创建安全实例后保留，30天后重新计次', async t => {
  const h = await securityFixture(t, { env: { SECURITY_MODE: 'enforce' } }), ip = '192.0.2.23';
  h.app.security.signals.emit({ signal: 'hp.path', ip });
  h.app.security.flush();
  h.advance(15 * 60_000);
  h.app.security.rules.purge();
  const security = createSecurity({ db: h.db, now: h.now, config: loadConfig({ SECURITY_MODE: 'enforce' }) });
  security.signals.emit({ signal: 'hp.path', ip });
  assert.equal(security.rules.activeBlock(ip).expires_at - h.now(), 60 * 60_000);
  security.flush();
  h.advance(31 * 86400_000);
  security.rules.purge();
  security.signals.emit({ signal: 'hp.path', ip });
  assert.equal(security.rules.activeBlock(ip).expires_at - h.now(), 15 * 60_000);
  security.flush();
});
