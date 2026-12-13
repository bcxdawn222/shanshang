import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openFixture, sizes } from './tryon-display-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
assert.equal(new URL(base).hostname, '127.0.0.1');
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const browser = await chromium.launch({ headless: true });
const display = fs.readFileSync(path.join(root, 'apps/device/src/assets/home-photos/male.jpg'));
const reference = fs.readFileSync(path.join(root, 'apps/device/src/assets/home-photos/female.jpg'));
const cases = [
  { name: '独立参考B覆盖展示图A的旧缓存', path: 'media/reference-b.jpg', cache: 'media/test.jpg', uploads: 1 },
  { name: '相同参考路径复用缓存', path: 'media/reference-b.jpg', cache: 'media/reference-b.jpg', uploads: 0 },
  { name: '替换为C后不复用B缓存', path: 'media/reference-c.jpg', cache: 'media/reference-b.jpg', uploads: 1 },
  { name: '恢复后使用展示图A', path: null, cache: 'media/reference-b.jpg', uploads: 1 },
  { name: '已有上游URL优先', path: 'media/reference-b.jpg', cache: 'media/test.jpg', uploads: 0, upstream: true },
  { name: '独立参考读取失败不改传展示图', path: 'media/reference-b.jpg', uploads: 0, failure: true },
];
try {
  for (const scenario of cases) {
    const fixture = await openFixture(browser, root, base, sizes[3], {
      firstGarment: { tryonReferencePath: scenario.path,
        xmaxUrl: scenario.upstream ? 'https://example.invalid/prepared-b.jpg' : null },
      media: { 'media/test.jpg': display, 'media/reference-b.jpg': scenario.failure ? null : reference,
        'media/reference-c.jpg': reference },
    });
    try {
      const { page, audit } = fixture;
      await page.evaluate(cache => {
        localStorage.setItem('shanshang.xmax-urls.v1', JSON.stringify(cache
          ? { 1: { path: cache, url: 'https://example.invalid/cached.jpg' } } : {}));
      }, scenario.cache);
      await page.locator('.garment-card').first().click();
      if (scenario.failure) {
        await page.getByText('读取服饰图片失败（404）', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => window.sdkAudit.options.length), 0);
        assert.equal(audit.mediaReads.includes('media/test.jpg'), false);
      } else {
        await page.waitForFunction(() => window.sdkAudit.options.length === 1);
        const sent = await page.evaluate(() => window.sdkAudit.options[0].context.referencePath);
        assert.equal(sent, scenario.upstream ? 'https://example.invalid/prepared-b.jpg'
          : scenario.uploads ? 'https://example.invalid/upload-1.jpg' : 'https://example.invalid/cached.jpg');
        const thumb = await page.locator('.tryon-thumb img').first().getAttribute('src');
        assert.ok(thumb.endsWith('/api/media/test.jpg'), '展示仍使用A');
      }
      const bytes = await page.evaluate(() => window.sdkAudit.uploads ?? []);
      assert.equal(bytes.length, scenario.uploads);
      if (scenario.uploads) assert.deepEqual(Buffer.from(bytes[0]), scenario.path ? reference : display);
      await page.locator('.tryon-back').click();
      assert.deepEqual(audit.unexpected, []);
      assert.deepEqual(audit.errors, []);
      console.log(`PASS ${scenario.name}`);
    } finally { await fixture.context.close(); }
  }
} finally { await browser.close(); }
