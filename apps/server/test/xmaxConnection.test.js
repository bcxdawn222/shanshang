import assert from 'node:assert/strict';
import { test } from 'node:test';
import { issueTemporaryKey } from '../src/lib/xmax.js';
import { isConnection } from '../../../packages/shared/src/consumer.ts';

for (const expiry of [1794117000000, '1794117000000', '2026-11-08T06:00:00Z']) {
  test(`临时密钥到期时间在服务端转为标准数字：${typeof expiry}/${expiry}`, async () => {
    const key = await issueTemporaryKey({
      config: { xmax: { apiKey: 'test-only', apiBase: 'https://example.invalid',
        keyExpireSeconds: 60, keyPointsLimit: 1 } },
      fetchImpl: async () => new Response(JSON.stringify({ data: {
        temporaryApiKey: 'isolated-key', expireTimestamp: expiry,
      } }), { status: 200 }),
    });
    assert.equal(typeof key.expireTimestamp, 'number');
    assert.ok(isConnection({ ...key, model: 'x2.1', prompt: '角色替换',
      referenceImageUrl: 'https://example.invalid/reference.png' }));
  });
}
test('临时密钥空到期时间保持null；无法解析的时间明确拒绝', async () => {
  for (const expiry of [null, 'not-a-date', {}, false]) {
    const call = () => issueTemporaryKey({
      config: { xmax: { apiKey: 'test-only', apiBase: 'https://example.invalid', keyExpireSeconds: 60, keyPointsLimit: 1 } },
      fetchImpl: async () => Response.json({ data: { temporaryApiKey: 'test-key', expireTimestamp: expiry } }),
    });
    if (expiry === null) assert.equal((await call()).expireTimestamp, null);
    else await assert.rejects(call, error => error.status === 502 && error.code === 'ENGINE_UPSTREAM_ERROR');
  }
});
