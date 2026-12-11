import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import { migrate, openDb } from '../src/db.js';
import { overseasFixture } from './overseasHarness.js';

const MIN = 60000;
test('032：空库与031存量迁移只添加默认字段，约束和重复迁移生效', () => {
  for (const existing of [false,true]) {
    const db = existing ? new Database(':memory:') : openDb();
    try {
      if (existing) {
        db.pragma('foreign_keys=ON');
        db.exec('CREATE TABLE schema_migration(name TEXT PRIMARY KEY,applied_at INTEGER NOT NULL)');
        const dir = new URL('../src/migrations/', import.meta.url);
        for (const name of fs.readdirSync(dir).filter(name => name.endsWith('.sql') && name < '032').sort()) {
          db.exec(fs.readFileSync(new URL(name,dir),'utf8'));
          db.prepare('INSERT INTO schema_migration VALUES (?,0)').run(name);
        }
        db.exec(`INSERT INTO account(id,role,username,password_hash,status,created_at,updated_at) VALUES(1,'merchant','old','x','approved',1,1);
          INSERT INTO merchant(account_id,brand_name) VALUES(1,'old');
          INSERT INTO garment(id,merchant_id,title,gender,image_key,status,available_at,created_at,updated_at) VALUES(1,1,'old','male','old.jpg','reviewing',100,1,1);
          INSERT INTO point_ledger(merchant_id,type,amount_milli,balance_after_milli,created_at) VALUES(1,'ADMIN_ADD',1000,1000,1);`);
      }
      migrate(db); migrate(db);
      assert.equal(db.prepare("SELECT count(*) FROM schema_migration WHERE name='032_overseas_admin_points_addon.sql'").pluck().get(),1);
      assert.equal(db.prepare("SELECT value FROM setting WHERE key='overseas_train_min_minutes'").pluck().get(),'20');
      assert.equal(db.prepare("SELECT value FROM setting WHERE key='fast_train_price_minor'").pluck().get(),'');
      assert.equal(db.prepare("SELECT count(*) FROM setting WHERE key='admin_ui_mode'").pluck().get(),0);
      for (const name of ['idx_garment_review_due','idx_boost_merchant','idx_boost_pending','idx_boost_item_garment'])
        assert.ok(db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(name));
      assert.deepEqual(db.prepare('SELECT provider,currency FROM recharge_package').get(),{ provider:'wechat',currency:'CNY' });
      if (existing) {
        assert.deepEqual(db.prepare('SELECT status,available_at,confirm_mode,train_mode,confirmed_at FROM garment').get(),
          {status:'reviewing',available_at:100,confirm_mode:'auto',train_mode:'standard',confirmed_at:null});
        assert.equal(db.prepare('SELECT ui_mode FROM merchant').pluck().get(),'domestic');
        assert.equal(db.prepare('SELECT occurred_at FROM point_ledger').pluck().get(),null);
        for (const sql of ["UPDATE merchant SET ui_mode='invalid'", "UPDATE garment SET confirm_mode='invalid'", "UPDATE garment SET train_mode='invalid'"])
          assert.throws(()=>db.exec(sql),/CHECK/);
        db.exec("INSERT INTO training_boost_order(order_no,merchant_id,provider,currency,unit_price_minor,amount_minor,created_at,expires_at) VALUES('TBtest',1,'mock','XXX',0,0,1,2)");
        assert.throws(()=>db.exec("UPDATE training_boost_order SET status='paid'"),/CHECK/);
        assert.throws(()=>db.exec("UPDATE training_boost_order SET amount_minor=0,provider='wechat'"),/CHECK/);
        db.exec("INSERT INTO training_boost_order_item(order_no,garment_id) VALUES('TBtest',1)");
        assert.throws(()=>db.exec("INSERT INTO training_boost_order_item(order_no,garment_id) VALUES('TBtest',1)"),/UNIQUE/);
        assert.throws(()=>db.exec("UPDATE training_boost_order_item SET skip_reason='invalid'"),/CHECK/);
      }
      assert.deepEqual(db.pragma('foreign_key_check'),[]);
    } finally { db.close(); }
  }
});

test('海外版别：环境、站点和商家优先级，白名单按方法和路由模板拦截', async t => {
  const h=await overseasFixture(t);
  let me=(await h.inject('GET','/api/auth/me')).json();
  assert.deepEqual(me.edition,{siteUiMode:'domestic',uiMode:'domestic',overseasAllowlist:[]});
  const mode=await h.inject('PUT',`/api/admin/merchants/${h.merchant.id}/ui-mode`,{uiMode:'overseas'},h.admin);
  assert.deepEqual(mode.json(),{merchantId:h.merchant.id,uiMode:'overseas',effectiveUiMode:'overseas'});
  assert.equal((await h.inject('GET','/api/admin/merchants',undefined,h.admin)).json().items[0].uiMode,'overseas');
  me=(await h.inject('GET','/api/auth/me')).json();
  assert.equal(me.edition.overseasAllowlist.length,4);
  for (const [method,url,payload] of [['GET','/api/merchant/stats/categories'],['POST','/api/merchant/garments/batch',{ids:[1],action:'delete'}],['DELETE','/api/merchant/garments/1']]) {
    const denied=await h.inject(method,url,payload);
    assert.equal(denied.statusCode,403,denied.body);assert.equal(denied.json().error.code,'EDITION_FEATURE_DISABLED');
  }
  assert.equal((await h.inject('GET','/api/merchant/not-a-route')).statusCode,404);
  for (const url of ['/api/merchant/profile','/api/merchant/garments','/api/merchant/points','/api/merchant/points/ledger','/api/merchant/recharge','/api/merchant/recharge/orders','/api/merchant/training-boost/config'])
    assert.equal((await h.inject('GET',url)).statusCode,200,url);
  await h.inject('PUT',`/api/admin/merchants/${h.merchant.id}/ui-mode`,{uiMode:'domestic'},h.admin);
  assert.equal((await h.inject('GET','/api/merchant/stats/categories')).statusCode,200);
  assert.equal((await h.inject('DELETE','/api/merchant/garments/99999')).statusCode,404);
  assert.equal((await h.putSettings({adminUiMode:'overseas'})).statusCode,200);
  assert.ok((await h.inject('GET','/api/auth/me',undefined,h.admin)).json().edition.overseasAllowlist.includes('/admin/settings'));
  assert.equal((await h.inject('GET','/api/admin/garments',undefined,h.admin)).statusCode,200);
  assert.equal((await h.putSettings({adminUiMode:null})).json().siteUiMode,'domestic');
  for (const patch of [{},{garmentConfirmMode:'x'},{overseasTrainMinMinutes:70},{lowPointsWarnThreshold:-1},{unexpected:1}])
    assert.equal((await h.putSettings(patch)).statusCode,400);
  const audit=h.db.prepare("SELECT detail FROM audit_log WHERE action='settings.overseas' ORDER BY id DESC").get();
  assert.deepEqual(JSON.parse(audit.detail).changed,['adminUiMode']);
});

test('海外训练：20–60分钟auto自动上架，manual到期确认且国内50–70分钟不变', async t => {
  const h=await overseasFixture(t);
  const domestic=await h.upload();
  assert.ok(domestic.availableAt-domestic.createdAt>=50*MIN && domestic.availableAt-domestic.createdAt<=70*MIN);
  await h.putSettings({adminUiMode:'overseas'});
  const automatic=await h.upload('female');
  assert.ok(automatic.availableAt-automatic.createdAt>=20*MIN && automatic.availableAt-automatic.createdAt<=60*MIN);
  await h.putSettings({garmentConfirmMode:'manual'});
  const manual=await h.upload('kid');
  const early=await h.inject('POST','/api/merchant/garments/confirm',{ids:[manual.id]});
  assert.deepEqual(early.json(),{ok:[],skipped:[{id:manual.id,reason:'TRAINING_NOT_DONE'}]});
  assert.equal(manual.gender,'kid');assert.equal(manual.confirmMode,'manual');assert.equal(manual.trainMode,'standard');
  h.advance(61*MIN);
  const items=(await h.inject('GET','/api/merchant/garments')).json().items;
  assert.equal(items.find(item=>item.id===automatic.id).status,'ready');
  const pending=items.find(item=>item.id===manual.id);
  assert.equal(pending.status,'reviewing');assert.equal(pending.awaitingConfirm,true);assert.equal(pending.remainingSeconds,0);
  const device=h.device();
  h.db.prepare('UPDATE merchant SET balance_milli=100000 WHERE account_id=?').run(h.merchant.id);
  let visible=(await h.deviceRequest(device,'GET','/api/device/garments')).json().items;
  assert.ok(visible.some(item=>item.id===automatic.id));assert.ok(!visible.some(item=>item.id===manual.id));
  assert.deepEqual((await h.inject('POST','/api/merchant/garments/confirm',{ids:[manual.id,999999]})).json(),
    {ok:[manual.id],skipped:[{id:999999,reason:'NOT_FOUND'}]});
  visible=(await h.deviceRequest(device,'GET','/api/device/garments')).json().items;
  assert.ok(visible.some(item=>item.id===manual.id));
  assert.equal(h.db.prepare('SELECT confirmed_at FROM garment WHERE id=?').pluck().get(manual.id),h.now());
  const future=h.garment({confirmMode:'manual'});
  assert.equal((await h.inject('POST',`/api/admin/garments/${future}/approve`,{},h.admin)).json().garment.confirmedAt,h.now());
});

test('manual未确认重新上线仍reviewing，配置不更改已有服饰快照',async t=>{
  const h=await overseasFixture(t,{ADMIN_UI_MODE:'overseas'});
  assert.equal((await h.inject('GET','/api/auth/me')).json().edition.siteUiMode,'overseas');
  await h.putSettings({adminUiMode:'domestic'});
  const id=h.garment({status:'offline',confirmMode:'manual',minutes:-1});
  h.db.prepare("UPDATE garment SET offline_by='merchant' WHERE id=?").run(id);
  assert.equal((await h.inject('POST',`/api/merchant/garments/${id}/online`)).json().garment.status,'reviewing');
  assert.equal((await h.putSettings({adminUiMode:null})).json().siteUiMode,'overseas');
  assert.equal(h.db.prepare('SELECT confirm_mode FROM garment WHERE id=?').pluck().get(id),'manual');
});

for (const invalidMode of [null, 'invalid']) {
  test(`确认模式配置${invalidMode === null ? '缺失' : '非法'}时明确失败且不写入服饰`, async t => {
    const h = await overseasFixture(t);
    assert.equal((await h.putSettings({ adminUiMode: 'overseas', garmentConfirmMode: 'manual' })).statusCode, 200);
    if (invalidMode === null) h.db.prepare("DELETE FROM setting WHERE key='garment_confirm_mode'").run();
    else h.db.prepare("UPDATE setting SET value=? WHERE key='garment_confirm_mode'").run(invalidMode);
    const before = h.db.prepare('SELECT COUNT(*) FROM garment').pluck().get();
    for (const [method, url, cookie] of [
      ['GET', '/api/admin/settings/overseas', h.admin],
      ['POST', '/api/merchant/garments', h.merchant.cookie],
    ]) {
      const response = await h.inject(method, url, undefined, cookie);
      assert.equal(response.statusCode, 500, response.body);
      assert.equal(response.json().error.code, 'CONFIG_INVALID');
      assert.match(response.json().error.message, /garment_confirm_mode/);
    }
    assert.equal(h.db.prepare('SELECT COUNT(*) FROM garment').pluck().get(), before);
  });
}


const invalidNumericSettings = [
  ['overseas_train_min_minutes', ['0', '-1', '241', '1.5']],
  ['overseas_train_max_minutes', ['0', '-1', '241', '1.5']],
  ['low_points_warn_threshold', ['-0.01', '100000.01']],
];
for (const [key, outsideRange] of invalidNumericSettings) {
  test(`数值配置 ${key} 异常时明确拒绝读取和真实上传`, async t => {
    const h = await overseasFixture(t, { ADMIN_UI_MODE: 'overseas' });
    const boundary = '----numeric-config-upload';
    const fields = { title: 'numeric-config', gender: 'male', collectionKey: 'male', placement: 'display', overflowToWarehouse: 'true' };
    const parts = Object.entries(fields).map(([name, value]) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
      Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]), Buffer.from(`\r\n--${boundary}--\r\n`));
    const before = h.db.prepare('SELECT COUNT(*) FROM garment').pluck().get();
    for (const value of [null, '', ' \t\r\n ', 'invalid', 'NaN', 'Infinity', '-Infinity', '1e309', ...outsideRange]) {
      await t.test(value === null ? '缺失' : `值 ${JSON.stringify(value)}`, async () => {
        if (value === null) h.db.prepare('DELETE FROM setting WHERE key=?').run(key);
        else h.db.prepare('INSERT INTO setting(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
          .run(key, value, h.now());
        const read = await h.inject('GET', '/api/admin/settings/overseas', undefined, h.admin);
        assert.equal(read.statusCode, 500, read.body);
        assert.equal(read.json().error.code, 'CONFIG_INVALID');
        assert.ok(read.json().error.message.includes(key), read.body);
        const uploaded = await h.app.inject({ method: 'POST', url: '/api/merchant/garments', headers: {
          cookie: h.merchant.cookie, 'content-type': `multipart/form-data; boundary=${boundary}`,
        }, payload: Buffer.concat(parts) });
        assert.equal(uploaded.statusCode, 500, uploaded.body);
        assert.equal(uploaded.json().error.code, 'CONFIG_INVALID');
        assert.ok(uploaded.json().error.message.includes(key), uploaded.body);
        assert.equal(h.db.prepare('SELECT COUNT(*) FROM garment').pluck().get(), before);
      });
    }
  });
}

test('数值配置：持久训练窗口下限大于上限时拒绝读取', async t => {
  const h = await overseasFixture(t);
  h.db.prepare("UPDATE setting SET value='61' WHERE key='overseas_train_min_minutes'").run();
  const response = await h.inject('GET', '/api/admin/settings/overseas', undefined, h.admin);
  assert.equal(response.statusCode, 500, response.body);
  assert.equal(response.json().error.code, 'CONFIG_INVALID');
  assert.match(response.json().error.message, /overseas_train_min_minutes/);
  assert.match(response.json().error.message, /overseas_train_max_minutes/);
});

test('数值配置：训练边界及零、小数预警线保持合法并用于上传', async t => {
  const h = await overseasFixture(t, { ADMIN_UI_MODE: 'overseas' });
  for (const [min, max, threshold] of [[1, 1, 0], [240, 240, 100000], [20, 60, 350.5]]) {
    const expected = { overseasTrainMinMinutes: min, overseasTrainMaxMinutes: max, lowPointsWarnThreshold: threshold };
    const saved = await h.putSettings(expected);
    assert.equal(saved.statusCode, 200, saved.body);
    const response = await h.inject('GET', '/api/admin/settings/overseas', undefined, h.admin);
    assert.equal(response.statusCode, 200, response.body);
    for (const [key, value] of Object.entries(expected)) {
      assert.equal(saved.json()[key], value);
      assert.equal(response.json()[key], value);
    }
    const garment = await h.upload();
    const duration = garment.availableAt - garment.createdAt;
    assert.ok(duration >= min * MIN && duration <= max * MIN, String(duration));
  }
});
