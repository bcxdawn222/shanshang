import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const version = JSON.parse(fs.readFileSync(path.resolve(root, '../magicmirror-dual/package.json'), 'utf8')).version;
const installerName = `MagicMirrorDual-Setup-${version}.exe`;
const installerUrl = `http://47.100.226.164/mc/download/${installerName}`;
const androidMeta = JSON.parse(fs.readFileSync(path.join(root, 'apps/android/app/build/outputs/apk/release/output-metadata.json'), 'utf8')).elements[0];
const androidName = `ShanshangLive-Android-${androidMeta.versionName}.apk`;
const androidUrl = `http://47.100.226.164/mc/download/android/${androidName}`;
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
const output = path.join(root, 'discuss/device-identity/screens/download');
fs.mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const errors = [];
try {
  for (const [width, height, colorScheme] of [[1440, 900, 'light'], [390, 844, 'light'], [320, 740, 'dark']]) {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const response = await page.goto('http://47.100.226.164/mc/download/');
    assert.equal(response.status(), 200);
    await page.getByRole('heading', { name: '闪裳广告机客户端', exact: true }).waitFor();
    assert.equal(await page.locator('header img').evaluate(image => image.complete && image.naturalWidth > 0), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const button = page.getByRole('link', { name: '下载并安装客户端', exact: true });
    assert.equal(new URL(await button.getAttribute('href'), page.url()).href, installerUrl);
    await page.locator('.status').filter({ hasText: '安装完成后客户端会自动启动' }).waitFor();
    assert.ok((await page.locator('.status').innerText()).includes('登录 Windows 后自动运行'));
    const box = await button.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.height >= 44);
    await page.screenshot({ path: path.join(output, `download-${width}-${colorScheme}.png`), fullPage: true });
    const downloaded = page.waitForEvent('download');
    await button.click();
    const download = await downloaded;
    assert.equal(download.suggestedFilename(), installerName);
    await download.cancel();
    const androidBtn = page.getByRole('link', { name: '下载安卓安装包', exact: true });
    assert.equal(new URL(await androidBtn.getAttribute('href'), page.url()).href, androidUrl);
    const androidDownloaded = page.waitForEvent('download');
    await androidBtn.click();
    const androidDownload = await androidDownloaded;
    assert.equal(androidDownload.suggestedFilename(), androidName);
    await androidDownload.cancel();
    const androidLatest = await page.request.get('http://47.100.226.164/mc/download/android/latest.json');
    assert.equal(androidLatest.status(), 200);
    const androidManifest = await androidLatest.json();
    assert.equal(androidManifest.versionName, androidMeta.versionName);
    assert.equal(androidManifest.versionCode, androidMeta.versionCode);
    const guide = await page.request.get('http://47.100.226.164/mc/download/device-guide.txt');
    assert.equal(guide.status(), 200);
    assert.equal((await guide.body()).subarray(0, 3).toString('hex'), 'efbbbf');
    assert.ok((await guide.text()).includes(`MagicMirrorDual ${version}`));
    const winLatest = await page.request.get('http://47.100.226.164/mc/download/windows/latest.json');
    assert.equal(winLatest.status(), 200);
    const winManifest = await winLatest.json();
    assert.equal(winManifest.version, version);
    for (const oldVersion of ['1.0.0', '1.0.1', '1.0.2', '1.0.3', '1.0.4', '1.0.7', '1.0.8', '1.0.9']) {
      if (oldVersion === version) continue;
      const old = await page.request.head(`http://47.100.226.164/mc/download/MagicMirrorDual-Setup-${oldVersion}.exe`,
        { maxRedirects: 0 });
      assert.equal(old.status(), 302);
      assert.equal(new URL(old.headers().location, page.url()).href, installerUrl);
    }
    const currentHead = await page.request.head(installerUrl, { maxRedirects: 0 });
    assert.equal(currentHead.status(), 200);
    console.log(`PASS ${width} ${colorScheme}: 下载页、图片、文字尺寸、安装包按钮、文件名、说明及旧版链接重定向`);
    await context.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
