import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = path.join(root, 'logs', 'original-browser');
fs.mkdirSync(out, { recursive: true });
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const browser = await chromium.launch({ headless: false, channel: 'msedge', args: [
  '--window-size=820,1000', '--window-position=30,20',
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
] });
const context = await browser.newContext({ viewport: null });
const page = await context.newPage();
page.on('pageerror', error => console.error('预览网页异常', error.message));
await page.goto('http://127.0.0.1:18320/preview');
await page.frameLocator('iframe').getByRole('heading', { name: '随心穿搭', exact: true }).waitFor();
await page.frameLocator('iframe').locator('.demo-picture img').evaluateAll(images => Promise.all(images.map(image => image.decode())));
await page.screenshot({ path: path.join(out, 'home.png') });
console.log('OPENED http://127.0.0.1:18320/preview；真实原版前端、本地只读资料、无付费生成');
console.log(`首页截图：${path.join(out, 'home.png')}`);
await new Promise(resolve => browser.once('disconnected', resolve));
