import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb } from '../src/db.js';
import { createEvents, redact } from '../src/security/events.ts';
import { makeApp } from './helpers.js';

test('安全事件500次同键合并、跨flush累加，路径不保存查询串', () => {
  const db = openDb(':memory:');
  try {
    let time = 60_000;
    const events = createEvents(db, () => time);
    for (let i = 0; i < 500; i++) events.emit({ signal: 'rt.forged', ip: '192.0.2.1',
      pathGroup: 'E', path: '/api/device/rt/session?token=secret' });
    assert.equal(events.size, 1);
    events.flush();
    const row = db.prepare('SELECT * FROM security_event').get();
    assert.equal(row.count, 500);
    assert.equal(row.path, '/api/device/rt/session');
    time += 500;
    events.emit({ signal: 'rt.forged', ip: '192.0.2.1', pathGroup: 'E' });
    events.flush();
    assert.equal(db.prepare('SELECT count FROM security_event').get().count, 501);
    events.emit({ signal: 'rt.forged', ip: '192.0.2.1', pathGroup: 'E', action: 'blocked' });
    events.flush();
    assert.equal(db.prepare('SELECT count(*) AS n FROM security_event').get().n, 2);
  } finally { db.close(); }
});
test('缓冲满200个键自动落库，30/180天分类清理', () => {
  const db = openDb(':memory:');
  try {
    let time = 60_000;
    const events = createEvents(db, () => time);
    for (let i = 1; i <= 200; i++) events.emit({ signal: 'scan.path', ip: `192.0.2.${i}` });
    assert.equal(events.size, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM security_event').get().n, 200);
    events.emit({ signal: 'hp.path', ip: '192.0.2.1' });
    events.emit({ signal: 'hp.canary', ip: '192.0.2.1', level: 'A', score: 0 });
    time += 31 * 86400_000;
    events.purge();
    assert.equal(db.prepare('SELECT count(*) AS n FROM security_event').get().n, 2);
    time += 150 * 86400_000;
    events.purge();
    assert.equal(db.prepare('SELECT count(*) AS n FROM security_event').get().n, 0);
  } finally { db.close(); }
});
test('redact清除票据、引用、Bearer、长串、URL、Cookie和控制字符', () => {
  const input = `rt1.opaque Bearer dev-secret rtref1:abc https://cdn.test/secret ${'x'.repeat(43)} Cookie=plain sl_dbg=private\u0000`;
  const output = redact(input);
  for (const secret of ['rt1.', 'rtref1:', 'Bearer', 'dev-secret', 'https://', 'plain', 'private', '\u0000'])
    assert.equal(output.includes(secret), false);
  assert.equal(redact('x '.repeat(500)).length, 200);
});
test('onClose同步清空尚未落库的安全事件', async () => {
  const h = await makeApp();
  h.app.security.signals.emit({ signal: 'scan.path', ip: '192.0.2.9' });
  await h.app.close();
  assert.equal(h.db.prepare("SELECT count FROM security_event WHERE signal='scan.path'").get().count, 1);
  await h.close();
});
