import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { consumerFixture } from './consumerFixture.js';

const exec = promisify(execFile);
function multipart(buffer, mime = 'video/webm') {
  const boundary = 'recording-test-boundary';
  return { headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="video"; filename="capture.webm"\r\nContent-Type: ${mime}\r\n\r\n`),
      buffer, Buffer.from(`\r\n--${boundary}--\r\n`)]) };
}
async function capture(t, seconds = 20.5) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sl-record-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'result.webm');
  await exec('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x240:rate=12',
    '-t', String(seconds), '-an', '-c:v', 'libvpx', '-b:v', '150k', file]);
  return fs.readFile(file);
}
async function completed(f, paid = false, durationSeconds = 20) {
  const payload = { requestId: randomUUID(), kind: 'character', contentId: f.ids.character, durationSeconds };
  let order;
  if (paid) {
    order = (await f.call('POST', 'consumer-orders', payload)).json().order;
    await f.notify(f.notification(order.orderNo));
  }
  const initial = paid ? await f.call('POST', 'character-sessions', { orderNo: order.orderNo })
    : await f.call('POST', 'consumer-test-access', payload);
  assert.equal(initial.statusCode, 201, initial.body);
  const id = paid ? initial.json().session.id : initial.json().access.id;
  const endpoint = `${paid ? 'character-sessions' : 'consumer-test-access'}/${id}`;
  await f.call('POST', `${endpoint}/ready`, {});
  for (let elapsed = 0; elapsed < durationSeconds; elapsed++) {
    if (elapsed % 5 === 0) await f.call('POST', `${endpoint}/heartbeat`, {});
    f.advance(1000);
  }
  const ended = await f.call('POST', `${endpoint}/end`, { reason: 'completed' });
  assert.equal(ended.statusCode, 200, ended.body);
  return endpoint;
}
async function upload(f, endpoint, bytes, mime, token = f.device.token) {
  const form = multipart(bytes, mime);
  return f.h.app.inject({ method: 'POST', url: `/api/device/${endpoint}/recording`,
    headers: { ...form.headers, authorization: `Bearer ${token}` }, payload: form.payload });
}

test('自定义角色录像按会话时长校验及转码，领取页与下载文件名一致', async t => {
  const f = await consumerFixture(t, { CONSUMER_TEST_DEVICE_IDS: '1' });
  for (const [paid, seconds] of [[false, 3], [true, 60]]) {
    const endpoint = await completed(f, paid, seconds);
    assert.equal((await upload(f, endpoint, await capture(t, seconds - 1))).statusCode, 422);
    const response = await upload(f, endpoint, await capture(t, seconds + .5));
    assert.equal(response.statusCode, 201, response.body);
    assert.equal(response.json().recording.durationSeconds, seconds);
    const url = new URL(response.json().recording.url).pathname.replace('/sl/', '/');
    assert.match((await f.h.app.inject(url)).body, new RegExp(`角色体验 · ${seconds}秒`));
    const file = await f.h.app.inject(`${url}/file?download=1`);
    assert.match(file.headers['content-disposition'], new RegExp(`character-${seconds}s.mp4`));
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sl-duration-test-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const target = path.join(dir, 'output.mp4');
    await fs.writeFile(target, file.rawPayload);
    const info = JSON.parse((await exec('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', target])).stdout);
    assert.equal(Number(info.format.duration), seconds);
    assert.equal(Number(info.streams[0].nb_frames), seconds * 24);
    assert.equal((await upload(f, endpoint, Buffer.from('retry'))).json().recording.url, response.json().recording.url);
  }
});

test('免费和付费角色完成后生成唯一20秒MP4，扫码页、Range及过期清理', async t => {
  const f = await consumerFixture(t, { CONSUMER_TEST_DEVICE_IDS: '1' });
  const video = await capture(t);
  for (const paid of [false, true]) {
    const endpoint = await completed(f, paid);
    const response = await upload(f, endpoint, video);
    assert.equal(response.statusCode, 201, response.body);
    const r = response.json().recording;
    assert.equal(r.durationSeconds, 20);
    assert.match(r.qrSvg, /<svg/);
    assert.equal(r.expiresAt - (await f.call('POST', `${endpoint}/end`, { reason: 'completed' })).json()[paid ? 'session' : 'access'].serverNow, 86400000);
    const again = await upload(f, endpoint, video);
    assert.equal(again.statusCode, 200, again.body);
    assert.equal(again.json().recording.url, r.url);
    const saved = f.h.db.prepare('SELECT * FROM character_recording ORDER BY id DESC LIMIT 1').get();
    assert.ok(saved.source_storage_key, '测试设备必须保留转码前原件，供花屏对照');
    assert.deepEqual(await f.h.storage.read(saved.source_storage_key), video);
    assert.equal('sourceStorageKey' in r, false, '领取接口不暴露原件地址');
    assert.equal((await f.h.app.inject(`/api/media/${saved.source_storage_key}`)).statusCode, 400,
      '诊断原件不得通过公开媒体地址访问');
    const url = new URL(r.url).pathname.replace('/sl/', '/');
    const page = await f.h.app.inject(url);
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /保存视频/);
    assert.match(page.headers['cache-control'], /no-store/);
    const download = await f.h.app.inject(`${url}/file?download=1`);
    assert.equal(download.statusCode, 200, download.body.slice(0, 100));
    assert.equal(download.headers['content-type'], 'video/mp4');
    assert.match(download.headers['content-disposition'], /attachment/);
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sl-mp4-test-'));
    t.after(() => fs.rm(tmp, { recursive: true, force: true }));
    const file = path.join(tmp, 'output.mp4');
    await fs.writeFile(file, download.rawPayload);
    const info = JSON.parse((await exec('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file])).stdout);
    assert.equal(info.streams[0].codec_name, 'h264');
    assert.equal(info.streams[0].pix_fmt, 'yuv420p');
    assert.equal(Number(info.format.duration), 20);
    const range = await f.h.app.inject({ url: `${url}/file`, headers: { range: 'bytes=0-99' } });
    assert.equal(range.statusCode, 206);
    assert.equal(range.rawPayload.length, 100);
    assert.equal((await f.h.app.inject({ url: `${url}/file`, headers: { range: 'bytes=999999999-' } })).statusCode, 416);
    f.advance(86400001);
    assert.equal((await f.h.app.inject(url)).statusCode, 410);
    assert.equal((await f.h.app.inject(`${url}/file`)).statusCode, 410);
  }
  assert.equal(f.h.db.prepare('SELECT COUNT(*) FROM character_recording').pluck().get(), 2);
  const { purgeExpiredRecordings } = await import('../src/consumer/recordings.ts');
  await purgeExpiredRecordings({ db: f.h.db, storage: f.h.storage,
    now: () => f.h.db.prepare('SELECT MAX(expires_at) FROM character_recording').pluck().get() + 1 });
  assert.equal(f.h.db.prepare('SELECT COUNT(*) FROM character_recording WHERE purged_at IS NOT NULL').pluck().get(), 2);
  for (const row of f.h.db.prepare('SELECT storage_key,source_storage_key FROM character_recording').all()) {
    assert.equal(await f.h.storage.exists(row.storage_key), false);
    assert.equal(await f.h.storage.exists(row.source_storage_key), false, '到期时同步清理原件');
  }
});

test('非测试设备录像不额外保留转码前原件', async t => {
  const f = await consumerFixture(t);
  const response = await upload(f, await completed(f, true), await capture(t));
  assert.equal(response.statusCode, 201, response.body);
  const row = f.h.db.prepare('SELECT * FROM character_recording ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.source_storage_key, null);
});

test('未完成、提前结束、越权、非法视频和短片均无录像二维码', async t => {
  const f = await consumerFixture(t, { CONSUMER_TEST_DEVICE_IDS: '1' });
  const initial = (await f.call('POST', 'consumer-test-access', {
    requestId: randomUUID(), kind: 'character', contentId: f.ids.character })).json();
  const endpoint = `consumer-test-access/${initial.access.id}`;
  assert.equal((await upload(f, endpoint, Buffer.from('invalid'))).statusCode, 409);
  await f.call('POST', `${endpoint}/end`, { reason: 'user_stop' });
  assert.equal((await upload(f, endpoint, Buffer.from('invalid'))).statusCode, 409);
  const done = await completed(f);
  assert.equal((await upload(f, done, Buffer.from('invalid'), 'text/plain')).statusCode, 415);
  assert.equal((await upload(f, done, Buffer.from('invalid'))).statusCode, 422);
  assert.equal((await upload(f, done, await capture(t, 2))).statusCode, 422);
  assert.equal((await upload(f, done, Buffer.from('invalid'), 'video/webm', 'wrong-token')).statusCode, 401);
  const other = (await f.h.app.inject({ method: 'POST', url: '/api/device/register' })).json();
  await f.inject('POST', '/api/admin/devices/bind', f.admin, { code: other.code, name: '其他设备' });
  assert.equal((await upload(f, done, Buffer.from('invalid'), 'video/webm', other.token)).statusCode, 404);
  assert.equal(f.h.db.prepare('SELECT COUNT(*) FROM character_recording').pluck().get(), 0);
});

test('录像上传限制32MB、单文件、无额外字段、十分钟上传期限；退款单不可领取', async t => {
  const f = await consumerFixture(t, { CONSUMER_TEST_DEVICE_IDS: '1' });
  const endpoint = await completed(f);
  assert.equal((await upload(f, endpoint, Buffer.alloc(32 * 1024 * 1024 + 1))).statusCode, 413);
  const form = multipart(Buffer.from('invalid'));
  const boundary = 'recording-test-boundary';
  const first = form.payload.subarray(0, form.payload.length - Buffer.byteLength(`--${boundary}--\r\n`));
  for (const extra of [
    `--${boundary}\r\nContent-Disposition: form-data; name="video"; filename="other.webm"\r\nContent-Type: video/webm\r\n\r\ninvalid\r\n--${boundary}--\r\n`,
    `--${boundary}\r\nContent-Disposition: form-data; name="extra"\r\n\r\ninvalid\r\n--${boundary}--\r\n`,
  ]) {
    const r = await f.h.app.inject({ method: 'POST', url: `/api/device/${endpoint}/recording`,
      headers: { ...form.headers, authorization: `Bearer ${f.device.token}` },
      payload: Buffer.concat([first, Buffer.from(extra)]) });
    assert.equal(r.statusCode, 413, r.body);
  }
  f.advance(600001);
  assert.equal((await upload(f, endpoint, Buffer.from('invalid'))).statusCode, 410);
  const paid = await completed(f, true);
  const row = f.h.db.prepare('SELECT * FROM character_session WHERE id=?').get(Number(paid.split('/')[1]));
  f.h.db.prepare(`INSERT INTO consumer_refund(refund_no,order_no,reason,status,created_at,next_check_at)
    VALUES(?,?,?,'requested',0,0)`).run(`RF${row.order_no}`, row.order_no, '隔离测试退款单');
  assert.equal((await upload(f, paid, Buffer.from('invalid'))).statusCode, 409);
  assert.equal((await f.h.app.inject('/api/media/recordings/aaaaaaaaaaaaaaaaaaaaaaaa.mp4')).statusCode, 400);
  assert.equal(f.h.db.prepare('SELECT COUNT(*) FROM character_recording').pluck().get(), 0);
});
