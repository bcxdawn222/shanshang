import fs from 'node:fs';
import path from 'node:path';
import { consumerFixture } from '../apps/server/test/consumerFixture.js';
export async function consumerUiFixture(root, env = {}) {
  let close;
  const f = await consumerFixture({ after(fn) { close = fn; } }, env);
  const image = fs.readFileSync(path.join(root, 'apps/device/src/assets/home-photos/female.jpg'));
  const online = await f.h.storage.put('online', image, 'jpg');
  const character = await f.h.storage.put('characters', image, 'jpg');
  f.h.db.prepare('UPDATE online_style SET image_path=?').run(online);
  f.h.db.prepare('UPDATE character_asset SET image_path=?').run(character);
  const categoryId = f.h.db.prepare("SELECT id FROM dict_item WHERE kind='category' LIMIT 1").pluck().get();
  const colorId = f.h.db.prepare("SELECT id FROM dict_item WHERE kind='color' LIMIT 1").pluck().get();
  const chart = await f.inject('POST', '/api/admin/size-charts', f.admin, {
    brand: '测试女装', categoryId, audience: 'adult', measurementKind: 'body', sourceNote: '隔离测试尺码表',
    enabled: true, rows: [{ label: 'M', height: { min: 160, max: 180 }, chest: { min: 80, max: 95 }, waist: null, hip: null }],
  });
  if (chart.statusCode !== 201) throw new Error(chart.body);
  const garmentId = Number(f.h.db.prepare(`INSERT INTO garment(merchant_id,title,gender,set_type,category_id,color_id,image_key,
    status,available_at,created_at,updated_at,size_chart_id) VALUES(?,'测试连衣裙','female','single',?,?,?,'ready',0,0,0,?)`)
    .run(f.merchant.id, categoryId, colorId, online, chart.json().id).lastInsertRowid);
  f.h.db.prepare('UPDATE merchant SET balance_milli=100000 WHERE account_id=?').run(f.merchant.id);
  const address = await f.h.app.listen({ host: '127.0.0.1', port: 0 });
  return { ...f, address, chartId: chart.json().id, garmentId, close };
}

export async function openInvitedCharacter(page, inviteCode) {
  await page.getByRole('button', { name: '角色体验', exact: true }).click();
  await page.getByLabel('邀请码', { exact: true }).fill(inviteCode);
  await page.getByRole('button', { name: '验证邀请码', exact: true }).click();
}
