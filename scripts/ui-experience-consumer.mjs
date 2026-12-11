import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { consumerUiFixture, openInvitedCharacter } from './consumer-ui-fixture.mjs';
import { sdk } from './tryon-display-fixture.mjs';
import { CHARACTER_CATEGORIES } from '../packages/shared/src/consumer.ts';
const root = fileURLToPath(new URL('../', import.meta.url));
const deviceBase = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const adminBase = process.env.UI_BASE_URL || 'http://127.0.0.1:15273/';
const screens = path.join(root, 'discuss/shanshang-device-experience-refresh/screens');
const temporary = fs.mkdtempSync(path.join(root, 'logs/experience-import-'));
fs.mkdirSync(screens, { recursive: true });
const fixture = await consumerUiFixture(root, { CONSUMER_TEST_DEVICE_IDS: '1', WECHAT_PAY_ENABLED: '0' });
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const browser = await chromium.launch({ headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const errors = [];
let failUpload = true;
async function intercept(page) {
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (![new URL(deviceBase).origin,new URL(adminBase).origin].includes(url.origin)) return route.abort();
    if (/\/@xmaxai_web-sdk\.js$|\/assets\/xmax-sdk-[^/]+\.js$/.test(url.pathname))
      return route.fulfill({ contentType:'text/javascript',body:sdk });
    const endpoint = url.pathname.split('/api/')[1];
    if (!endpoint) return route.continue();
    if (failUpload && /^admin\/characters\/\d+\/image$/.test(endpoint)) {
      failUpload = false;
      return route.fulfill({ status:503,json:{error:{message:'隔离测试：首次上传失败'}} });
    }
    // DevTools读取multipart时省略磁盘文件正文；直接转发原请求，不能重建为空文件。
    if (/^admin\/characters\/\d+\/image$/.test(endpoint))
      return route.continue({url:`${fixture.address}/api/${endpoint}${url.search}`});
    const payload = route.request().postDataBuffer();
    const response = await route.fetch({url:`${fixture.address}/api/${endpoint}${url.search}`,
      ...(payload ? { postData: payload } : {})});
    if (response.status() >= 400) console.error('隔离接口错误',endpoint,response.status(),await response.text());
    return route.fulfill({ response });
  });
}
try {
  const context = await browser.newContext({ viewport:{width:1080,height:1920}, permissions:['camera'] });
  await context.addInitScript(device => {
    localStorage.setItem('shanshang.device',JSON.stringify(device));
    window.sdkAudit = {mode:'early',connections:0,disconnects:0,sets:[],frames:[],options:[],resources:[],inputs:[]};
  }, fixture.device);
  const page = await context.newPage(); page.setDefaultTimeout(15000);
  await page.clock.install(); await intercept(page);
  await page.goto(`${deviceBase}?home=demo`);
  await page.getByRole('heading',{name:'随心穿搭',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'体型尺码 · Coming Soon',exact:true}).count(),1);
  await page.getByRole('button',{name:'线上款式',exact:true}).click();
  await page.locator('.consumer-item').first().click();
  await page.getByRole('link',{name:'打开购买链接',exact:true}).waitFor();
  assert.equal(await page.locator('.consumer-qr').count(),0);
  assert.equal(fixture.h.db.prepare('SELECT count(*) FROM consumer_order').pluck().get(),0);
  await page.screenshot({path:path.join(screens,'free-online.png')});
  await page.getByRole('button',{name:'返回首页',exact:true}).click();
  await openInvitedCharacter(page, fixture.inviteCode);
  for (const c of CHARACTER_CATEGORIES.filter(item => item.value !== 'funny'))
    await page.getByRole('tab',{name:c.label,exact:true}).waitFor();
  assert.equal(await page.getByRole('tab',{name:'搞怪风',exact:true}).count(),0);
  await page.getByRole('tab',{name:'科幻风',exact:true}).click();
  await page.locator('.consumer-item').first().click();
  await page.locator('.character-output.is-ready video').waitFor();
  assert.equal(await page.evaluate(() => typeof window.shanshangDiagnostics), 'undefined');
  assert.equal(await page.evaluate(() => Object.values(window.sdkAudit.diagnosticListeners ?? {}).every(Boolean)), true);
  assert.equal(await page.evaluate(()=>window.sdkAudit.options.at(-1).faceRestoration),false,
    '角色全身效果不启用普通试穿的人脸恢复');
  assert.equal(await page.evaluate(()=>window.sdkAudit.beauty.every(value=>value===undefined)),true);
  assert.equal(await page.locator('.consumer-qr').count(),0);
  await page.screenshot({path:path.join(screens,'free-character.png')});
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button',{name:'返回首页',exact:true}).click();
  await page.waitForFunction(()=>window.sdkAudit.disconnects===1);
  await page.evaluate(() => sessionStorage.setItem('shanshang.tryon-diagnostics', '1'));
  await openInvitedCharacter(page, fixture.inviteCode);
  await page.getByRole('tab',{name:'科幻风',exact:true}).click();
  await page.locator('.consumer-item').first().click();
  await page.locator('.character-output.is-ready video').waitFor();
  assert.equal(await page.evaluate(() => window.shanshangDiagnostics().uplink.sample.captureFrameRate), 24);
  for (let i = 0; i < 4; i++) { fixture.advance(5000); await page.clock.runFor(5000); }
  await page.getByText('录像完成',{exact:true}).waitFor();
  await page.getByRole('button',{name:'重试上传',exact:true}).waitFor();
  assert.equal(await page.locator('.character-recording-qr').count(),0,
    '快进页面时钟不能伪造真实20秒录像；短片应拒绝生成二维码');
  await page.waitForFunction(()=>window.sdkAudit.disconnects===2);
  assert.equal(await page.evaluate(() => typeof window.shanshangDiagnostics), 'undefined');
  assert.equal(await page.evaluate(() => window.sdkAudit.explicitDiagnosticCleanup), true);
  assert.equal(fixture.h.db.prepare("SELECT state FROM consumer_test_access WHERE kind='character' ORDER BY id DESC LIMIT 1").pluck().get(),'ended');
  assert.equal(await page.locator('.character-camera video').evaluate(v=>v.srcObject.getVideoTracks()[0].readyState),'live');
  assert.equal(fixture.h.db.prepare('SELECT count(*) FROM consumer_order').pluck().get(),0);
  assert.equal(fixture.h.db.prepare('SELECT count(*) FROM consumer_test_access').pluck().get(),3);
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button',{name:'返回首页',exact:true}).click();
  fixture.h.db.prepare('UPDATE character_asset SET title=?').run('角色名称长度与图片排版检查'.repeat(6));
  for (const viewport of [{width:320,height:740},{width:1080,height:1920}]) {
    await page.setViewportSize(viewport);
    await openInvitedCharacter(page, fixture.inviteCode);
    await page.getByRole('tab',{name:'科幻风',exact:true}).click();
    await page.locator('.consumer-item').first().waitFor();
    const filters = await page.locator('.consumer-tabs').boundingBox();
    await page.locator('.consumer-grid').evaluate(el=>{el.scrollTop=el.scrollHeight;});
    assert.deepEqual(await page.locator('.consumer-tabs').boundingBox(),filters);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    const back = page.getByRole('button',{name:'‹ 返回',exact:true});
    assert.equal(await back.evaluate(el=>{
      const r=el.getBoundingClientRect();
      return r.y>=0 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    }),true);
    await page.screenshot({path:path.join(screens,`character-long-${viewport.width}.png`)});
    await page.getByRole('button',{name:'返回首页',exact:true}).click();
  }
  await context.close();
  const adminContext = await browser.newContext({viewport:{width:1440,height:1000}});
  await adminContext.addCookies([{name:'sl_sid',value:fixture.admin.split('=')[1],url:adminBase}]);
  const admin = await adminContext.newPage(); await intercept(admin);
  await admin.goto(`${adminBase}#/admin/consumer-content`);
  await admin.locator('.el-radio-button').filter({hasText:'角色体验'}).click();
  await admin.getByRole('button',{name:'文件夹导入',exact:true}).click();
  const folder = path.join(temporary,'游戏风'); fs.mkdirSync(folder);
  fs.copyFileSync(path.join(root,'apps/device/src/assets/home-photos/male.jpg'),path.join(folder,'测试角色.jpg'));
  await admin.locator('input[webkitdirectory]').setInputFiles(temporary);
  const dialog = admin.getByRole('dialog');
  await dialog.locator('.el-form-item').filter({hasText:'素材来源与使用授权说明'}).locator('input').fill('本地隔离测试素材');
  const before = fixture.h.db.prepare('SELECT count(*) FROM character_asset').pluck().get();
  await dialog.getByRole('button',{name:'导入未完成项',exact:true}).click();
  await dialog.getByText('隔离测试：首次上传失败',{exact:true}).waitFor();
  assert.equal(fixture.h.db.prepare('SELECT count(*) FROM character_asset').pluck().get(),before+1);
  await dialog.getByRole('button',{name:'导入未完成项',exact:true}).click();
  await dialog.getByText('已导入',{exact:true}).waitFor();
  assert.equal(fixture.h.db.prepare('SELECT count(*) FROM character_asset').pluck().get(),before+1);
  assert.equal(fixture.h.db.prepare('SELECT category FROM character_asset ORDER BY id DESC LIMIT 1').pluck().get(),'game');
  await admin.screenshot({path:path.join(screens,'character-folder-import.png')});
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await admin.goto(`${adminBase}#/admin/consumer-orders`);
  await admin.getByRole('tab',{name:'免费测试记录',exact:true}).click();
  await admin.getByRole('columnheader',{name:'顾客费用',exact:true}).waitFor();
  assert.equal(await admin.locator('.consumer-filters').isVisible(),false);
  assert.equal(await admin.locator('.consumer-totals').isVisible(),false);
  const [refreshed] = await Promise.all([
    admin.waitForResponse(response => response.url().includes('/api/admin/consumer-test-access')
      && response.request().method() === 'GET'),
    admin.getByRole('button',{name:'刷新免费记录',exact:true}).click(),
  ]);
  assert.equal(refreshed.status(), 200);
  assert.equal((await refreshed.json()).items.length, 3);
  await admin.waitForFunction(() => [...document.querySelectorAll('button')]
    .some(button => button.textContent.includes('刷新免费记录') && !button.disabled));
  assert.equal(await admin.getByRole('button',{name:'刷新免费记录',exact:true}).isEnabled(),true);
  assert.equal(await admin.getByRole('cell',{name:'免费',exact:true}).count(),3);
  await admin.screenshot({path:path.join(screens,'free-access-records.png'),animations:'disabled'});
  await adminContext.close();
  assert.deepEqual(errors,[]);
  console.log('PASS 体型识别入口暂停、免费线上和角色无付款码、首帧20秒自动断开、六风格及两尺寸长名、离页断开、导入失败重试不重复创建、独立免费记录；支付与Xmax为模拟');
} catch (error) {
  for (const context of browser.contexts()) for (const page of context.pages())
    console.error('界面诊断',page.url(),await page.locator('.el-dialog,.consumer-status').allTextContents().catch(()=>[]));
  console.error('隔离上游调用',fixture.state.calls);
  throw error;
} finally {
  await browser.close(); await fixture.close();
  if (!path.resolve(temporary).startsWith(path.resolve(root,'logs')+path.sep+'experience-import-')) throw new Error('临时目录越界');
  fs.rmSync(temporary,{recursive:true,force:true});
}
