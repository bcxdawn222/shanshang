import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openFixture } from './tryon-display-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = process.env.DEVICE_UI_BASE || 'http://127.0.0.1:15190/';
const output = path.join(root, 'discuss/shanshang-device-experience-refresh/screens');
fs.mkdirSync(output, { recursive: true });
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright');
const browser = await chromium.launch({ headless: true });
try {
  for (const viewport of [{ width: 1080, height: 1920 }, { width: 320, height: 740 }]) {
    const fixture = await openFixture(browser, root, base, viewport, { headMode: 'mock' });
    try {
      const { page } = fixture;
      await page.goto(`${base}?home=demo`);
      await page.getByRole('button', { name: '流行男装', exact: true }).click();
      await page.locator('.garment-card').first().waitFor();
      assert.equal(await page.locator('.catalog-filters').count(), 1, '分类必须在固定侧栏');
      assert.equal(await page.locator('.outfit-types').count(), 0, '取消横向顶部筛选');
      assert.equal(await page.locator('.catalog-filters .catalog-filter').evaluateAll(buttons => buttons.every(button => {
        const r = button.getBoundingClientRect(), side = button.parentElement.getBoundingClientRect();
        return r.left >= side.left - 1 && r.right <= side.right + 1;
      })), true, '筛选按钮不能超出侧栏而被横向裁掉文字');
      const image = await page.locator('.garment-img').first().evaluate(el => ({
        width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height,
        parent:el.parentElement.getBoundingClientRect().height,style:getComputedStyle(el).aspectRatio }));
      console.log('商品图片尺寸', viewport.width, image);
      assert.ok(image.height >= image.width * 1.3, '商品图片比例应为3:4，不得被挤小');
      const before = await page.locator('.catalog-filters').boundingBox();
      await page.locator('.catalog-results').evaluate(el => { el.scrollTop = el.scrollHeight; });
      assert.deepEqual(await page.locator('.catalog-filters').boundingBox(), before);
      const back = page.getByRole('button', { name: '‹ 返回', exact: true });
      const rect = await back.boundingBox();
      assert.ok(rect.y >= 0 && rect.y + rect.height <= viewport.height);
      assert.equal(await back.evaluate(el => getComputedStyle(el).backgroundImage), 'none');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await page.screenshot({ path: path.join(output, `wardrobe-${viewport.width}.png`) });
      console.log(`PASS 固定衣库与清晰按钮 ${viewport.width}×${viewport.height}`);
      const items = await page.evaluate(async () => (await (await fetch('/api/device/garments')).json()).items);
      let emptyHot = false;
      await page.route('**/api/device/hot',route=>route.fulfill({json:{
        items:emptyHot?[]:items.map((item,i)=>({...item,tryonCount:20-i})),
      }}));
      await page.getByRole('button',{name:'返回首页',exact:true}).click();
      for (const name of ['热门榜','AI智趣推荐']) {
        await page.getByRole('button',{name,exact:true}).click();
        if (name==='AI智趣推荐') {
          await page.locator('.pick').filter({has:page.getByText('男士',{exact:true})}).click();
          await page.locator('.pick').first().click();
          await page.locator('.pick').first().click();
        }
        await page.locator('.garment-card').first().waitFor();
        const image = await page.locator('.garment-img').first().boundingBox();
        assert.ok(Math.abs(image.width/image.height-.75)<.02,`${name}复用3:4大图`);
        const title = await page.locator('.garment-title').first().boundingBox();
        assert.ok(title.y>=image.y+image.height-1,`${name}名称在图下`);
        assert.equal(await page.locator('.garment-title').first().evaluate(el=>
          Math.abs(el.getBoundingClientRect().height-parseFloat(getComputedStyle(el).lineHeight)*2)<1),true,
          `${name}名称只占完整两行`);
        if(name==='热门榜') {
          const rank=await page.locator('.garment-rank').first().boundingBox();
          const discount=await page.locator('.garment-discount').first().boundingBox();
          assert.ok(rank.y+rank.height<=discount.y||discount.y+discount.height<=rank.y||
            rank.x+rank.width<=discount.x||discount.x+discount.width<=rank.x,'排名与优惠角标不能重叠');
        }
        await page.locator('.page-body').evaluate(el=>{el.scrollTop=el.scrollHeight;});
        assert.equal(await back.evaluate(el=>{
          const r=el.getBoundingClientRect();return r.y>=0&&el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        }),true,`${name}滚动不移走返回`);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
        await page.screenshot({path:path.join(output,`${name==='热门榜'?'popular':'recommend'}-${viewport.width}.png`)});
        await page.getByRole('button',{name:'返回首页',exact:true}).click();
      }
      emptyHot = true;
      await page.getByRole('button',{name:'热门榜',exact:true}).click();
      await page.getByText('暂无内容',{exact:true}).waitFor();
      await page.screenshot({path:path.join(output,`popular-empty-${viewport.width}.png`)});
      assert.deepEqual(fixture.audit.errors,[]);
      assert.deepEqual(fixture.audit.unexpected,[]);
      console.log(`PASS 热门榜/推荐长名称、3:4图片、空榜与返回 ${viewport.width}×${viewport.height}`);
    } finally { await fixture.context.close(); }
  }
} finally { await browser.close(); }
