import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256 } from '../src/lib/tokens.js';
import { securityFixture } from './securityFixture.js';
import { Writable } from 'node:stream';

test('正确口令签发4小时HttpOnly严格Cookie；篡改/过期失效，删除清除', async t => {
  const h = await securityFixture(t, { env: { DEVTOOL_BYPASS_SHA256: sha256('debug-test-secret'), COOKIE_SECURE: '1' } });
  const post = await h.app.inject({ method: 'POST', url: '/api/debug-bypass', payload: { code: 'debug-test-secret' } });
  assert.equal(post.statusCode, 204);
  const cookie = post.headers['set-cookie'];
  assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Strict/); assert.match(cookie, /Secure/);
  assert.match(cookie, /Max-Age=14400/);
  const value = post.cookies.find(c => c.name === 'sl_dbg').value;
  const status = cookieValue => h.app.inject({ url: '/api/debug-bypass/status', headers: { cookie: `sl_dbg=${cookieValue}` } });
  assert.deepEqual((await status(value)).json(), { enabled: true });
  assert.equal((await status(value)).headers['cache-control'], 'no-store');
  assert.deepEqual((await status(`${value.slice(0, -3)}xyz`)).json(), { enabled: false });
  h.advance(4 * 3600_000 + 1);
  assert.deepEqual((await status(value)).json(), { enabled: false });
  const cleared = await h.app.inject({ method: 'DELETE', url: '/api/debug-bypass' });
  assert.equal(cleared.statusCode, 204);
  assert.match(cleared.headers['set-cookie'], /Max-Age=0/);
});
test('错误5次后正确口令也恒403，15分钟解锁；明文配置只留下哈希', async t => {
  const secret = 'debug-test-secret';
  const h = await securityFixture(t, { env: { DEVTOOL_BYPASS_SECRET: secret } });
  const post = code => h.app.inject({ method: 'POST', url: '/api/debug-bypass', payload: { code } });
  for (let i = 0; i < 5; i++) assert.equal((await post(`wrong-${i}`)).statusCode, 403);
  assert.equal((await post(secret)).statusCode, 403);
  assert.equal((await h.app.inject({ method: 'POST', url: '/api/debug-bypass', payload: '{broken',
    headers: { 'content-type': 'application/json' } })).statusCode, 403);
  h.app.security.flush();
  assert.equal(JSON.stringify(h.db.prepare('SELECT * FROM security_event').all()).includes(secret), false);
  h.advance(15 * 60_000);
  assert.equal((await post(secret)).statusCode, 204);
});
test('未配置口令时POST恒403，status为false', async t => {
  const h = await securityFixture(t);
  assert.equal((await h.app.inject({ method: 'POST', url: '/api/debug-bypass', payload: { code: 'anything' } })).statusCode, 403);
  assert.deepEqual((await h.app.inject('/api/debug-bypass/status')).json(), { enabled: false });
  assert.equal((await h.app.inject({ method: 'POST', url: '/api/debug-bypass' })).statusCode, 403);
});

test('请求日志和安全事件不包含口令、Cookie、Bearer、票据或引用', async t => {
  const lines = [];
  const stream = new Writable({ write(chunk, _encoding, next) { lines.push(String(chunk)); next(); } });
  const secret = 'private-debug-code';
  const h = await securityFixture(t, { env: { DEVTOOL_BYPASS_SECRET: secret }, logger: { stream, level: 'info' } });
  await h.app.inject({ method: 'POST', url: `/api/debug-bypass?sl_dbg=${secret}`, payload: { code: secret } });
  await h.app.inject({ url: '/api/.env?password=query-private', headers: {
    cookie: 'sl_dbg=cookie-private', authorization: 'Bearer device-private', 'x-rt-token': 'rt1.opaque-private',
  } });
  await h.app.inject({ method: 'POST', url: '/api/device/rt/session',
    payload: { model: 'rtref1:reference-private' }, headers: { 'x-rt-token': 'rt1.opaque-private' } });
  h.app.security.flush();
  const output = lines.join('') + JSON.stringify(h.db.prepare('SELECT * FROM security_event').all());
  for (const value of [secret, 'query-private', 'cookie-private', 'device-private',
    'opaque-private', 'reference-private', 'Bearer', 'rt1.', 'rtref1:']) assert.equal(output.includes(value), false, value);
});
