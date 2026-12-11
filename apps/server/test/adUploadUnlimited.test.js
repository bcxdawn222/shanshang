import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { loginAdmin, makeApp } from './helpers.js';

const MB = 1024 * 1024;
const CHUNK = Buffer.alloc(64 * 1024, 1);
const BOUNDARY = '----shanshangUnlimitedVideo';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// 分块生成请求，避免把整个大视频或 multipart 载入内存。
async function* upload(head, size, filename, mime) {
  yield Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="name"\r\n\r\n大文件回归\r\n`);
  yield Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`);
  yield head;
  for (let remaining = size - head.length; remaining > 0; remaining -= CHUNK.length) {
    yield CHUNK.subarray(0, Math.min(remaining, CHUNK.length));
  }
  yield Buffer.from(`\r\n--${BOUNDARY}--\r\n`);
}

const cases = [
  { route: '/api/admin/ads/assets', filename: 'large.mp4', mime: 'video/mp4',
    head: Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom')]) },
  { route: '/api/admin/character-ads', filename: 'large.webm', mime: 'video/webm',
    head: Buffer.from([0x1a, 0x45, 0xdf, 0xa3]) },
];

for (const fixture of cases) {
  test(`广告上传默认配置：${fixture.route} 接受 211MiB 视频且保留图片 10MiB 上限`, async (t) => {
    const h = await makeApp();
    t.after(() => h.close());
    const cookie = await loginAdmin(h.app);
    const origin = await h.app.listen({ host: '127.0.0.1', port: 0 });
    const send = (head, size, filename, mime) => fetch(`${origin}${fixture.route}`, {
      method: 'POST',
      headers: { cookie, 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
      body: Readable.from(upload(head, size, filename, mime)),
      duplex: 'half',
    });

    const size = 211 * MB;
    const video = await send(fixture.head, size, fixture.filename, fixture.mime);
    const result = await video.json();
    assert.equal(video.status, 201, JSON.stringify(result));
    assert.equal(result.item.type, 'video');
    assert.equal(result.item.sizeBytes, size);
    assert.equal((await stat(path.join(h.mediaDir, result.item.url.replace(/^media\//, '')))).size, size);
    const range = await h.app.inject({
      method: 'GET', url: `/api/${result.item.url}`, headers: { range: 'bytes=0-3' },
    });
    assert.equal(range.statusCode, 206);
    assert.deepEqual(range.rawPayload, fixture.head.subarray(0, 4));

    const image = await send(PNG, 10 * MB, 'boundary.png', 'image/png');
    assert.equal(image.status, 201, await image.text());
    const oversized = await send(PNG, 10 * MB + 1, 'oversized.png', 'image/png');
    assert.equal(oversized.status, 413);
    assert.equal((await oversized.json()).error.code, 'FILE_TOO_LARGE');
    const listing = await h.app.inject({ method: 'GET', url: fixture.route, headers: { cookie } });
    assert.equal(listing.json().items.length, 2, '超限图片不写入素材记录');
  });
}
