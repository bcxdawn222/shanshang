import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyTransaction } from '../src/payments/orders.ts';
import { createPaymentRegistry } from '../src/payments/registry.ts';
import { createWechat } from '../src/payments/wechat.ts';
import { loadConfig } from '../src/config.js';
import { overseasFixture } from './overseasHarness.js';

const mockPackage={id:'mock-usd',name:'测试积分',amountFen:100,pointsMilli:12345,enabled:true,provider:'mock',currency:'USD'};
test('海外充值目录未配置；USD不受39元价格锁；mock充值、重复同步与重放只加一次精确积分',async t=>{
  const h=await overseasFixture(t,{PAYMENT_MOCK_ENABLED:'1'});
  await h.putSettings({adminUiMode:'overseas'});
  assert.equal((await h.inject('GET','/api/merchant/recharge')).json().state,'unconfigured');
  const configure=await h.inject('PUT','/api/admin/points/config',{rechargePackages:[mockPackage]},h.admin);
  assert.equal(configure.statusCode,200,configure.body);
  const catalog=(await h.inject('GET','/api/merchant/recharge')).json();
  assert.equal(catalog.state,'ready');assert.equal(catalog.onlineAvailable,true);
  assert.equal(catalog.packages[0].priceLocked,false);assert.equal(catalog.packages[0].amountMinor,100);
  assert.equal(catalog.packages[0].points,12.35);assert.equal(catalog.packages[0].currency,'USD');
  const create=()=>h.inject('POST','/api/merchant/recharge/orders',{packageId:'mock-usd'});
  const created=await Promise.all([create(),create()]);
  assert.equal(created[0].statusCode,200,created[0].body);
  const order=created[0].json().order;
  assert.equal(order.orderNo,created[1].json().order.orderNo);
  assert.equal(order.provider,'mock');assert.equal(order.currency,'USD');assert.equal(order.amountMinor,100);
  assert.ok(order.qrDataUrl.startsWith('data:image/png;base64,'));assert.equal(order.checkoutUrl,null);
  const paid=await h.inject('POST',`/api/merchant/recharge/orders/${order.orderNo}/mock-pay`);
  assert.equal(paid.statusCode,200,paid.body);assert.equal(paid.json().order.status,'paid');
  assert.equal(h.db.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').pluck().get(h.merchant.id),12345);
  const transaction={orderNo:order.orderNo,appid:'',mchid:'',currency:'USD',total:100,state:'SUCCESS',transactionId:`MOCK-${order.orderNo}`,paidAt:h.now()};
  applyTransaction(h.db,transaction,h.now());
  assert.throws(()=>applyTransaction(h.db,{...transaction,transactionId:'DIFFERENT'},h.now()),error=>error.code==='PAYMENT_MISMATCH');
  assert.equal((await h.inject('POST',`/api/merchant/recharge/orders/${order.orderNo}/sync`)).json().order.status,'paid');
  assert.equal((await h.inject('GET',`/api/merchant/recharge/orders/${order.orderNo}`)).json().order.status,'paid');
  assert.equal((await h.inject('POST',`/api/merchant/recharge/orders/${order.orderNo}/mock-pay`)).statusCode,409);
  const ledger=h.db.prepare('SELECT type,amount_milli FROM point_ledger').all();
  assert.deepEqual(ledger,[{type:'ADMIN_ADD',amount_milli:12345}]);
});

test('套餐按版别过滤；mock默认关闭；占位通道显式503且不泄露环境密钥',async t=>{
  const env={PAYMENT_OVERSEAS_ENABLED:'1',PAYMENT_OVERSEAS_MERCHANT_ID:'merchant',PAYMENT_OVERSEAS_API_KEY:'secret-value',
    PAYMENT_OVERSEAS_NOTIFY_URL:'https://example.test/notify',PAYMENT_OVERSEAS_CURRENCIES:'USD'};
  const h=await overseasFixture(t,env);
  const factory={...mockPackage,id:'overseas',provider:'overseas_gateway'};
  await h.inject('PUT','/api/admin/points/config',{rechargePackages:[mockPackage,factory]},h.admin);
  assert.deepEqual((await h.inject('GET','/api/merchant/recharge')).json().packages,[]);
  assert.equal((await h.inject('POST','/api/merchant/recharge/orders',{packageId:'overseas'})).statusCode,400);
  await h.putSettings({adminUiMode:'overseas'});
  const result=await h.inject('POST','/api/merchant/recharge/orders',{packageId:'overseas'});
  assert.equal(result.statusCode,503);assert.equal(result.json().error.code,'PROVIDER_NOT_INTEGRATED');
  assert.equal(h.db.prepare('SELECT count(*) FROM recharge_order').pluck().get(),0);
  const catalog=await h.inject('GET','/api/merchant/recharge');
  assert.equal(catalog.body.includes('secret-value'),false);assert.equal(catalog.json().packages[0].id,'overseas');
  assert.equal(catalog.json().providers.find(item=>item.provider==='overseas_gateway').integrated,false);
  assert.equal((await h.inject('POST',`/api/merchant/recharge/orders/SL${'a'.repeat(30)}/mock-pay`)).statusCode,404);
  assert.equal((await h.inject('POST',`/api/merchant/training-boost/orders/TB${'a'.repeat(30)}/mock-pay`)).statusCode,404);
  const config=loadConfig(env),registry=createPaymentRegistry(config,createWechat(config.wechat));
  for(const provider of [registry.overseas_gateway,registry.factory_qr]) {
    for(const call of [()=>provider.create({orderNo:'x',purpose:'recharge',description:'x',amountMinor:100,currency:'USD',expiresAt:h.now()}),()=>provider.query('x'),()=>provider.close('x')])
      await assert.rejects(call,error=>error.status===503&&error.code==='PROVIDER_NOT_INTEGRATED');
    assert.throws(()=>provider.notification('{}',new Headers()),error=>error.code==='PROVIDER_NOT_INTEGRATED');
  }
  for(const url of ['/api/payments/overseas_gateway/notify','/api/payments/factory_qr/notify','/api/payments/training-boost/factory_qr/notify']) {
    const response=await h.app.inject({method:'POST',url,payload:'{}',headers:{'content-type':'application/json'}});
    assert.equal(response.statusCode,503);assert.deepEqual(response.json(),{code:'FAIL',message:'支付通知未确认'});
  }
});

test('国内价格锁只约束wechat+CNY，mock订单同步支持到期关闭',async t=>{
  const h=await overseasFixture(t,{PAYMENT_MOCK_ENABLED:'1'});
  const configure=packages=>h.inject('PUT','/api/admin/points/config',{rechargePackages:packages},h.admin);
  const locked=await configure([{...mockPackage,provider:'wechat',currency:'CNY'}]);
  assert.equal(locked.statusCode,400);assert.equal(locked.json().error.code,'PRICE_MISMATCH');
  assert.equal((await configure([{...mockPackage,provider:'wechat',currency:'USD'}])).statusCode,200);
  assert.equal((await configure([mockPackage])).statusCode,200);
  const created=await h.inject('POST','/api/merchant/recharge/orders',{packageId:mockPackage.id});
  const order=created.json().order;
  h.advance(16*60000);
  const synced=await h.inject('POST',`/api/merchant/recharge/orders/${order.orderNo}/sync`);
  assert.equal(synced.json().order.status,'closed');
  assert.equal(h.db.prepare('SELECT count(*) FROM point_ledger').pluck().get(),0);
});

test('非微信充值不依赖微信配置，后台轮询同样关闭到期mock订单',async t=>{
  const h=await overseasFixture(t,{PAYMENT_MOCK_ENABLED:'1'});
  await h.inject('PUT','/api/admin/points/config',{rechargePackages:[mockPackage]},h.admin);
  const order=(await h.inject('POST','/api/merchant/recharge/orders',{packageId:mockPackage.id})).json().order;
  h.advance(16*60000);
  await h.app.pollRecharges();
  assert.equal((await h.inject('GET',`/api/merchant/recharge/orders/${order.orderNo}`)).json().order.status,'closed');
});
