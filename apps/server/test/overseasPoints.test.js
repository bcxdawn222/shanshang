import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendEntry, consumptionSummary, queryLedger } from '../src/lib/points.js';
import { encodeRtRef } from '../../../packages/shared/src/rtCodec.ts';
import { overseasFixture } from './overseasHarness.js';
import { fakeEngine, securityFixture } from './securityFixture.js';

const DAY=86400000;
test('积分读模型：30s+15s合成单次45s，A→B→A不合并，raw不变并保留缩略图',async t=>{
  const h=await overseasFixture(t);
  const device=h.device(), other=h.device();
  const a=h.garment(), b=h.garment({title:'B'});
  function segment(garmentId,deviceId,durationMs,sessionId,occurredAt,now=h.now()) {
    appendEntry(h.db,{merchantId:h.merchant.id,type:'TRYON_CONSUME',amountMilli:-durationMs/60,
      garmentId,deviceId,durationMs,sessionId,occurredAt,now});
  }
  segment(a,device.id,30000,'session-a',h.now()-45000,h.now()-15000);
  segment(a,device.id,15000,'session-a',h.now()-15000);
  let ledger=queryLedger(h.db,{merchantId:h.merchant.id,view:'sessions'});
  assert.equal(ledger.total,1);
  assert.deepEqual({durationMs:ledger.items[0].durationMs,consumedPoints:ledger.items[0].consumedPoints,segmentCount:ledger.items[0].segmentCount,
    occurredAt:ledger.items[0].occurredAt,settledAt:ledger.items[0].settledAt,balanceAfter:ledger.items[0].balanceAfter},
    {durationMs:45000,consumedPoints:0.75,segmentCount:2,occurredAt:h.now()-45000,settledAt:h.now(),balanceAfter:-0.75});
  assert.equal(ledger.items[0].garmentImageUrl,'media/garments/test.jpg');
  assert.equal(ledger.items[0].garmentGender,'male');
  assert.equal(queryLedger(h.db,{merchantId:h.merchant.id}).total,2);
  segment(b,device.id,6000,'session-a',h.now());segment(a,device.id,6000,'session-a',h.now());
  ledger=queryLedger(h.db,{merchantId:h.merchant.id,view:'sessions'});
  assert.deepEqual(ledger.items.map(item=>item.garmentId),[a,b,a]);
  segment(a,other.id,6000,'session-a',h.now());segment(a,device.id,6000,'session-a',h.now());
  ledger=queryLedger(h.db,{merchantId:h.merchant.id,deviceId:device.id,view:'sessions'});
  assert.equal(ledger.total,3);assert.equal(ledger.items[0].segmentCount,2);
  segment(a,device.id,6000,null,h.now());segment(a,device.id,6000,null,h.now());
  assert.equal(queryLedger(h.db,{merchantId:h.merchant.id,view:'sessions'}).total,6);
  const summary=consumptionSummary(h.db,h.merchant.id,h.now());
  assert.deepEqual(summary.last24h,{count:6,durationMs:81000,consumedPoints:1.35});
  assert.deepEqual(summary.last7d,summary.last24h);
  const admin=(await h.inject('GET',`/api/admin/points/ledger?merchantId=${h.merchant.id}&view=sessions`,undefined,h.admin)).json();
  assert.deepEqual(admin.summary,summary);
  assert.equal((await h.inject('GET','/api/admin/points/ledger',undefined,h.admin)).json().summary,null);
});

test('设备看板隔离、分页、滚动汇总、离线发生时刻、可选后台二维码',async t=>{
  const h=await overseasFixture(t,{ADMIN_PORTAL_URL:'https://example.test/admin'});
  const d1=h.device(),d2=h.device();
  const g=h.garment({status:'ready',minutes:-1});
  const offline=h.now()-2*DAY;
  const report=await h.deviceRequest(d1,'POST','/api/device/tryon/segments',{sessionId:'offline-record',segments:[{seq:0,garmentId:g,durationMs:60000,occurredAt:offline}]});
  assert.equal(report.statusCode,200,report.body);
  assert.deepEqual(report.json(),{accepted:1,duplicates:0,skipped:0,balance:-1,lowPointsAlert:true});
  for(const [seq,occurredAt] of [[0,h.now()-8*DAY],[1,h.now()+300001]]) {
    const response=await h.deviceRequest(d2,'POST','/api/device/tryon/segments',{sessionId:'out-of-window',segments:[{seq,garmentId:g,durationMs:6000,occurredAt}]});
    assert.equal(response.statusCode,200,response.body);
  }
  const alien=Number(h.db.prepare("INSERT INTO account(role,username,password_hash,status,created_at,updated_at) VALUES('merchant','alien','x','approved',0,0)").run().lastInsertRowid);
  h.db.prepare("INSERT INTO merchant(account_id,brand_name) VALUES(?,'alien')").run(alien);
  const alienGarment=h.garment({merchantId:alien,status:'ready',minutes:-1});
  appendEntry(h.db,{merchantId:alien,type:'TRYON_CONSUME',amountMilli:-1000,garmentId:alienGarment,durationMs:60000,now:h.now()});
  const all=(await h.deviceRequest(d1,'GET','/api/device/points/dashboard')).json();
  assert.equal(all.total,2);assert.equal(all.items[1].occurredAt,offline);assert.equal(all.items[0].occurredAt,h.now());
  assert.ok(all.items.every(item=>item.garmentId===g));
  assert.deepEqual(all.summary.last24h,{count:1,durationMs:12000,consumedPoints:0.2});
  assert.deepEqual(all.summary.last7d,{count:2,durationMs:72000,consumedPoints:1.2});
  assert.ok(all.recharge.portalQrDataUrl.startsWith('data:image/png;base64,'));
  assert.equal(all.recharge.portalUrl,'https://example.test/admin');
  assert.ok(all.items.every(item=>!('brandName'in item)&&!('note'in item)&&!('actorId'in item)));
  const one=(await h.deviceRequest(d1,'GET','/api/device/points/dashboard?scope=device')).json();
  assert.equal(one.total,1);assert.equal(one.items[0].isThisDevice,true);assert.equal(one.summary.last24h.count,0);
  assert.equal((await h.deviceRequest(d1,'GET','/api/device/points/dashboard?limit=1&offset=1')).json().items[0].occurredAt,offline);
  for(const query of ['limit=51','offset=-1','scope=alien','merchantId=999'])
    assert.equal((await h.deviceRequest(d1,'GET',`/api/device/points/dashboard?${query}`)).statusCode,400);
  const unbound=h.device(null);
  assert.equal((await h.deviceRequest(unbound,'GET','/api/device/points/dashboard')).statusCode,403);
  assert.equal((await h.app.inject({url:'/api/device/points/dashboard'})).statusCode,401);
});

test('权威计费真实心跳水位和关闭在看板只算一次，349/350/351预警与hide_threshold独立',async t=>{
  const engine=fakeEngine();
  const h=await securityFixture(t,{fetchImpl:engine.fetchImpl,env:{TRYON_BILLING_MODE:'authoritative'}});
  const merchant=h.merchant('bound',351000),device=h.device(merchant);
  const url='https://cdn.example.test/points.png',garment=h.garment(merchant,url);
  const token=(await h.issue(device)).token;
  const request=(method,url,payload)=>h.app.inject({method,url,payload,headers:h.headers(device,token)});
  assert.equal((await request('POST','/api/device/rt/session',{model:'x2.1'})).statusCode,200);
  assert.equal((await request('POST','/api/device/rt/client-event/relay',{sessionId:'session-001',modelId:'x2.1',data:{event:'switch',params:{ref_image_path:encodeRtRef(url)}}})).statusCode,200);
  const startedAt=h.now();
  h.advance(30000);assert.equal((await request('PUT','/api/device/rt/session/session-001/heartbeat')).statusCode,200);
  h.advance(15000);assert.equal((await request('DELETE','/api/device/rt/session/session-001')).statusCode,200);
  const dashboard=(await request('GET','/api/device/points/dashboard')).json();
  assert.equal(dashboard.items[0].occurredAt,startedAt);
  assert.equal(dashboard.total,1);assert.equal(dashboard.items[0].durationMs,45000);
  assert.equal(dashboard.items[0].segmentCount,2);assert.equal(dashboard.items[0].consumedPoints,0.75);
  assert.equal(dashboard.items[0].balanceAfter,350.25);
  for(const balance of [349,350,351]) {
    h.db.prepare('UPDATE merchant SET balance_milli=? WHERE account_id=?').run(balance*1000,merchant);
    const heartbeat=(await request('POST','/api/device/heartbeat')).json();
    assert.equal(heartbeat.pointsBalance,balance);assert.equal(heartbeat.lowPointsWarnThreshold,350);
    assert.equal(heartbeat.lowPointsAlert,balance<=350);
    const short=(await request('POST','/api/device/tryon/segments',{sessionId:'legacy-client',segments:[{seq:0,garmentId:garment,durationMs:1}]})).json();
    assert.deepEqual(short,{accepted:0,duplicates:1,skipped:0,balance,lowPointsAlert:balance<=350});
    assert.equal((await request('GET','/api/device/garments')).json().items.length,1);
  }
  assert.equal(h.db.prepare("SELECT value FROM setting WHERE key='hide_threshold'").pluck().get(),'5');
  h.db.prepare("UPDATE setting SET value='0' WHERE key='low_points_warn_threshold'").run();
  assert.equal((await request('POST','/api/device/heartbeat')).json().lowPointsAlert,false);
});

test('多设备并发交错的计费分段按各设备连续试穿聚合', async t => {
  const h = await overseasFixture(t);
  const first = h.device(), second = h.device();
  const garmentId = h.garment();
  for (const [device, durationMs, occurredAt] of [
    [first, 30000, h.now() - 45000], [second, 30000, h.now() - 45000],
    [first, 15000, h.now() - 15000], [second, 15000, h.now() - 15000],
  ]) {
    appendEntry(h.db, { merchantId: h.merchant.id, type: 'TRYON_CONSUME',
      amountMilli: -durationMs / 60, garmentId, deviceId: device.id,
      durationMs, sessionId: 'concurrent-session', occurredAt, now: h.now() });
  }
  assert.equal(queryLedger(h.db, { merchantId: h.merchant.id }).total, 4);
  const merchant = await h.inject('GET', '/api/merchant/points/ledger?view=sessions');
  const dashboard = await h.deviceRequest(first, 'GET', '/api/device/points/dashboard');
  for (const response of [merchant, dashboard]) {
    assert.equal(response.statusCode, 200, response.body);
    const ledger = response.json();
    assert.equal(ledger.total, 2);
    assert.deepEqual(ledger.items.map(item => item.deviceId), [second.id, first.id]);
    for (const item of ledger.items) {
      assert.equal(item.segmentCount, 2);
      assert.equal(item.durationMs, 45000);
      assert.equal(item.consumedPoints, 0.75);
      assert.equal(item.occurredAt, h.now() - 45000);
    }
    const summary = response === merchant ? (await h.inject('GET', '/api/merchant/points')).json().summary : ledger.summary;
    assert.deepEqual(summary.last24h, { count: 2, durationMs: 90000, consumedPoints: 1.5 });
  }
  const current = (await h.deviceRequest(first, 'GET', '/api/device/points/dashboard?scope=device')).json();
  assert.equal(current.total, 1);
  assert.equal(current.items[0].deviceId, first.id);
  assert.deepEqual(current.summary.last24h, { count: 1, durationMs: 45000, consumedPoints: 0.75 });
});

test('无设备的历史分段按会话隔离且空会话不合并', async t => {
  const h = await overseasFixture(t);
  const garmentId = h.garment();
  for (const sessionId of ['first', 'first', 'second', null, '']) {
    appendEntry(h.db, { merchantId: h.merchant.id, type: 'TRYON_CONSUME', amountMilli: -100,
      garmentId, deviceId: null, durationMs: 6000, sessionId, now: h.now() });
  }
  const ledger = queryLedger(h.db, { merchantId: h.merchant.id, view: 'sessions' });
  assert.equal(ledger.total, 4);
  assert.deepEqual(ledger.items.map(item => item.segmentCount), [1, 1, 1, 2]);
});


