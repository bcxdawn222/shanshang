import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const updater = require('../../magicmirror-dual/electron/self-updater.cjs');

const SHA = 'a'.repeat(64);
const BASE_MANIFEST = {
  schemaVersion: 1,
  version: '1.0.11',
  exeUrl: '/mc/download/MagicMirrorDual-Setup-1.0.11.exe',
  sha256: SHA,
  sizeBytes: 108_000_000,
  publishedAt: '2026-12-01T00:00:00.000Z',
  mandatory: false,
  releaseNotes: '修复与优化',
};

test('更新偏好归一化与延迟天数白名单生效', () => {
  assert.deepEqual(updater.normalizeUpdatePreferences(null), { autoUpdate: true, delayDays: 0 });
  assert.deepEqual(updater.normalizeUpdatePreferences({ autoUpdate: false, delayDays: 7 }), { autoUpdate: false, delayDays: 7 });
  assert.deepEqual(updater.normalizeUpdatePreferences({ autoUpdate: true, delayDays: 5 }), { autoUpdate: true, delayDays: 0 });
  for (const d of [0, 1, 3, 7, 14, 30]) {
    assert.equal(updater.normalizeUpdatePreferences({ delayDays: d }).delayDays, d);
  }
});

test('版本号比较与同源清单安全校验拒绝跨源或伪造文件名', () => {
  assert.equal(updater.compareSemver('1.0.10', '1.0.9'), 1);
  assert.equal(updater.compareSemver('1.0.10', '1.0.10'), 0);
  assert.equal(updater.compareSemver('1.0.9', '1.0.10'), -1);

  assert.equal(
    updater.manifestUrlForStartUrl('http://47.100.226.164/mc/'),
    'http://47.100.226.164/mc/download/windows/latest.json',
  );
  const parsed = updater.parseAndValidateManifest(BASE_MANIFEST, { baseUrl: 'http://47.100.226.164/mc/' });
  assert.equal(parsed.exeUrl, 'http://47.100.226.164/mc/download/MagicMirrorDual-Setup-1.0.11.exe');

  assert.throws(
    () => updater.parseAndValidateManifest(
      { ...BASE_MANIFEST, exeUrl: 'https://evil.example/mc/download/MagicMirrorDual-Setup-1.0.11.exe' },
      { baseUrl: 'http://47.100.226.164/mc/' },
    ),
    /不同源/,
  );
  assert.throws(
    () => updater.parseAndValidateManifest(
      { ...BASE_MANIFEST, exeUrl: '/mc/download/MagicMirrorDual-Setup-1.0.99.exe' },
      { baseUrl: 'http://47.100.226.164/mc/' },
    ),
    /不一致/,
  );
  assert.throws(
    () => updater.parseAndValidateManifest(
      { ...BASE_MANIFEST, sha256: 'not-a-hash' },
      { baseUrl: 'http://47.100.226.164/mc/' },
    ),
    /摘要无效/,
  );
});

test('自动更新开关、更新延迟天数与手动检查决策契约正确', () => {
  const manifest = updater.parseAndValidateManifest(BASE_MANIFEST, { baseUrl: 'http://47.100.226.164/mc/' });
  const day0 = Date.parse('2026-12-01T12:00:00.000Z');
  const day4 = Date.parse('2026-12-05T12:00:00.000Z');

  assert.equal(updater.evaluateUpdateDecision({ manifest, currentVersion: '1.0.11', prefs: { autoUpdate: true, delayDays: 0 }, nowMs: day0 }).action, 'up-to-date');
  assert.deepEqual(
    updater.evaluateUpdateDecision({ manifest, currentVersion: '1.0.10', prefs: { autoUpdate: false, delayDays: 0 }, manual: false, nowMs: day0 }),
    { action: 'available', autoInstall: false, deferUntil: null },
  );
  const deferred = updater.evaluateUpdateDecision({ manifest, currentVersion: '1.0.10', prefs: { autoUpdate: true, delayDays: 3 }, manual: false, nowMs: day0 });
  assert.equal(deferred.action, 'deferred');
  assert.equal(deferred.deferUntil, Date.parse('2026-12-04T00:00:00.000Z'));

  const due = updater.evaluateUpdateDecision({ manifest, currentVersion: '1.0.10', prefs: { autoUpdate: true, delayDays: 3 }, manual: false, nowMs: day4 });
  assert.deepEqual(due, { action: 'download', autoInstall: true, deferUntil: null });

  const manualHit = updater.evaluateUpdateDecision({ manifest, currentVersion: '1.0.10', prefs: { autoUpdate: false, delayDays: 30 }, manual: true, nowMs: day0 });
  assert.deepEqual(manualHit, { action: 'download', autoInstall: false, deferUntil: null });
});

test('安装包 SHA256 与静默更新参数校验准确', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shanshang-upd-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test.bin');
  const payload = Buffer.from('shanshang-installer-test-payload');
  await fs.writeFile(file, payload);
  const sha = crypto.createHash('sha256').update(payload).digest('hex');

  const ok = await updater.verifyFileSha256(file, sha, payload.length);
  assert.equal(ok.ok, true);
  const badSize = await updater.verifyFileSha256(file, sha, payload.length + 1);
  assert.equal(badSize.ok, false);
  const badHash = await updater.verifyFileSha256(file, '0'.repeat(64), payload.length);
  assert.equal(badHash.ok, false);
  assert.deepEqual(updater.buildSilentInstallArgs(), ['--updated', '/S', '--force-run']);
});
