import assert from 'node:assert/strict';
import { test } from 'node:test';
import { overseasFixture } from './overseasHarness.js';
import { setupPayment } from './rechargeHarness.ts';
import { loadConfig } from '../src/config.js';
import { createWechat } from '../src/payments/wechat.ts';
import { createPaymentRegistry } from '../src/payments/registry.ts';
import { applyBoostTransaction } from '../src/trainingBoost/orders.ts';
import { applyTransaction } from '../src/payments/orders.ts';
import { applyConsumerTransaction } from '../src/consumer/orders.ts';

function mockContext(h) {
  const config=loadConfig({PAYMENT_MOCK_ENABLED:'1'}),payment=createWechat(config.wechat);
  return {db:h.db,now:h.now,config,payment,payments:createPaymentRegistry(config,payment)};
}
const create=(h,ids)=>h.inject('POST','/api/merchant/training-boost/orders',{garmentIds:ids});
test('加速未配置返回503，配置严格校验且记录审计，mock默认不注册',async t=>{
  const h=await overseasFixture(t);
  const id=h.garment();
  const response=await create(h,[id]);
  assert.equal(response.statusCode,503);assert.equal(response.json().error.code,'BOOST_PAYMENT_UNCONFIGURED');
  assert.equal((await h.inject('GET','/api/merchant/training-boost/config')).json().priceMinor,null);
  for(const payload of [{},{minMinutes:6},{currency:'usd'},{provider:'wechat',currency:'USD'},{vendorConfig:{'invalid-key':'value'}}])
    assert.equal((await h.inject('PUT','/api/admin/training-boost/config',payload,h.admin)).statusCode,400);
  const saved=await h.inject('PUT','/api/admin/training-boost/config',{provider:'factory_qr',priceMinor:50,currency:'USD',vendorConfig:{productId:'x'}},h.admin);
  assert.equal(saved.statusCode,200,saved.body);assert.equal(saved.json().configured,false);
  assert.deepEqual(saved.json().vendorConfig,{productId:'x'});
  assert.equal(h.db.prepare("SELECT count(*) FROM audit_log WHERE action='training_boost.config'").pluck().get(),1);
  assert.equal((await h.inject('POST',`/api/merchant/training-boost/orders/TB${'a'.repeat(30)}/mock-pay`)).statusCode,404);
});

test('mock加速付款：3–5分钟自动上架，不扣积分，不延长训练，重复支付确认幂等',async t=>{
  const h=await overseasFixture(t,{PAYMENT_MOCK_ENABLED:'1'});
  const id=h.garment({confirmMode:'manual'});
  const created=await create(h,[id]);assert.equal(created.statusCode,200,created.body);
  const order=created.json().order;
  assert.equal(order.amountMinor,0);assert.equal(order.currency,'XXX');assert.equal(order.provider,'mock');
  assert.equal((await h.inject('GET','/api/merchant/garments')).json().items[0].boostPending,true);
  const duplicate=await create(h,[id]);assert.equal(duplicate.statusCode,400);assert.match(duplicate.json().error.message,/IN_PENDING_ORDER/);
  const paid=await h.inject('POST',`/api/merchant/training-boost/orders/${order.orderNo}/mock-pay`);
  assert.equal(paid.statusCode,200,paid.body);assert.equal(paid.json().order.status,'paid');
  assert.equal(paid.json().order.appliedCount,1);assert.equal(paid.json().order.skippedCount,0);assert.equal(paid.json().order.needsReview,false);
  const garment=h.db.prepare('SELECT * FROM garment WHERE id=?').get(id);
  assert.equal(garment.train_mode,'accelerated');assert.equal(garment.confirm_mode,'auto');
  assert.ok(garment.available_at-h.now()>=3*60000&&garment.available_at-h.now()<=5*60000);
  applyBoostTransaction(mockContext(h),{orderNo:order.orderNo,appid:'',mchid:'',state:'SUCCESS',total:0,currency:'XXX',transactionId:`MOCK-${order.orderNo}`,paidAt:h.now()});
  assert.equal(h.db.prepare('SELECT count(*) FROM point_ledger').pluck().get(),0);
  assert.equal((await h.inject('POST',`/api/merchant/training-boost/orders/${order.orderNo}/mock-pay`)).statusCode,409);
  h.advance(5*60000+1);
  assert.equal((await h.inject('GET','/api/merchant/garments')).json().items.find(item=>item.id===id).status,'ready');
  const device=h.device();h.db.prepare('UPDATE merchant SET balance_milli=100000 WHERE account_id=?').run(h.merchant.id);
  assert.ok((await h.deviceRequest(device,'GET','/api/device/garments')).json().items.some(item=>item.id===id));
  const soon=h.garment({confirmMode:'manual',minutes:1});const original=h.db.prepare('SELECT available_at FROM garment WHERE id=?').pluck().get(soon);
  const next=(await create(h,[soon])).json().order;
  await h.inject('POST',`/api/merchant/training-boost/orders/${next.orderNo}/mock-pay`);
  assert.equal(h.db.prepare('SELECT available_at FROM garment WHERE id=?').pluck().get(soon),original);
});

test('加速付款事务失败完全回滚，服饰校验与跨商家查询隔离',async t=>{
  const h=await overseasFixture(t,{PAYMENT_MOCK_ENABLED:'1'});
  const ready=h.garment({status:'ready'}),soon=h.garment({minutes:1}),id=h.garment();
  for(const [ids,reason] of [[[9999],'NOT_FOUND'],[[ready],'NOT_REVIEWING'],[[soon],'NOT_NEEDED']]) {
    const response=await create(h,ids);assert.equal(response.statusCode,400);assert.match(response.json().error.message,new RegExp(reason));
  }
  const order=(await create(h,[id])).json().order;
  h.db.exec("CREATE TRIGGER fail_boost BEFORE UPDATE OF train_mode ON garment BEGIN SELECT RAISE(ABORT,'test rollback'); END");
  assert.equal((await h.inject('POST',`/api/merchant/training-boost/orders/${order.orderNo}/mock-pay`)).statusCode,500);
  assert.equal(h.db.prepare('SELECT status FROM training_boost_order').pluck().get(),'pending');
  assert.equal(h.db.prepare('SELECT applied_at FROM training_boost_order_item').pluck().get(),null);
  h.db.exec('DROP TRIGGER fail_boost');
  assert.equal((await h.inject('POST',`/api/merchant/training-boost/orders/${order.orderNo}/mock-pay`)).statusCode,200);
  const invalid=await create(h,[id]);assert.equal(invalid.statusCode,400);assert.match(invalid.json().error.message,/ALREADY_ACCELERATED/);
  const unauthorized=await h.app.inject({url:`/api/merchant/training-boost/orders/${order.orderNo}`});assert.equal(unauthorized.statusCode,401);
});

test('失效自动关单覆盖驳回/批准/删除/到期，晚到付款跳过失效项且需要人工处理',async t=>{
  const h=await overseasFixture(t,{PAYMENT_MOCK_ENABLED:'1'}),ctx=mockContext(h);
  for(const action of ['reject','approve','delete','due']) {
    const id=h.garment();const order=(await create(h,[id])).json().order;
    if(action==='delete') await h.inject('DELETE',`/api/merchant/garments/${id}`);
    else if(action==='due') {h.db.prepare('UPDATE garment SET available_at=? WHERE id=?').run(h.now(),id);await h.inject('GET','/api/merchant/garments');}
    else await h.inject('POST',`/api/admin/garments/${id}/${action}`,action==='reject'?{note:'rejected'}:{},h.admin);
    let view=(await h.inject('GET',`/api/merchant/training-boost/orders/${order.orderNo}`)).json().order;
    assert.equal(view.status,'closed',action);assert.equal(view.needsReview,true);
    assert.equal((await h.inject('POST',`/api/merchant/training-boost/orders/${order.orderNo}/mock-pay`)).statusCode,409);
    applyBoostTransaction(ctx,{orderNo:order.orderNo,appid:'',mchid:'',state:'SUCCESS',total:0,currency:'XXX',transactionId:`LATE-${order.orderNo}`,paidAt:h.now()});
    view=(await h.inject('GET',`/api/merchant/training-boost/orders/${order.orderNo}`)).json().order;
    assert.equal(view.status,'paid');assert.equal(view.needsReview,true);assert.equal(view.skippedCount,1);
    assert.equal(view.items[0].skipReason,'NOT_REVIEWING');
  }
  const a=h.garment(),b=h.garment();const order=(await create(h,[a,b])).json().order;
  await h.inject('POST',`/api/admin/garments/${a}/reject`,{note:'rejected'},h.admin);
  assert.equal((await h.inject('GET',`/api/merchant/training-boost/orders/${order.orderNo}`)).json().order.status,'pending');
  const result=await h.inject('POST',`/api/merchant/training-boost/orders/${order.orderNo}/mock-pay`);
  assert.equal(result.json().order.needsReview,true);assert.equal(result.json().order.appliedCount,1);assert.equal(result.json().order.skippedCount,1);
});

test('微信加速单走真实签名通知与查询，订单金额快照、三表交易号冲突被拒',async t=>{
  const s=await setupPayment();t.after(()=>s.close());
  const configure=await s.inject('PUT','/api/admin/training-boost/config',s.admin,{provider:'wechat',currency:'CNY',priceMinor:100});
  assert.equal(configure.statusCode,200,configure.body);assert.equal(configure.json().configured,true);
  const garment=()=>Number(s.h.db.prepare(`INSERT INTO garment(merchant_id,title,gender,image_key,status,available_at,created_at,updated_at)
    VALUES(?,'boost','male','x.jpg','reviewing',?,?,?)`).run(s.merchant.id,s.h.now()+3600000,s.h.now(),s.h.now()).lastInsertRowid);
  const first=(await s.inject('POST','/api/merchant/training-boost/orders',s.merchant.cookie,{garmentIds:[garment(),garment()]})).json().order;
  assert.equal(first.amountMinor,200);
  await s.inject('PUT','/api/admin/training-boost/config',s.admin,{priceMinor:150});
  assert.equal((await s.notify(s.notification(first.orderNo,{amount:{total:300,currency:'CNY'}}))).statusCode,400);
  const notification=s.notification(first.orderNo);
  assert.deepEqual((await Promise.all([s.notify(notification),s.notify(notification)])).map(result=>result.statusCode),[204,204]);
  assert.equal((await s.inject('GET',`/api/merchant/training-boost/orders/${first.orderNo}`)).json().order.amountMinor,200);
  assert.equal(s.balance(),0);
  const recharge=await s.create();
  assert.equal((await s.notify(s.notification(recharge.orderNo,{transaction_id:`WX${first.orderNo}`}))).statusCode,400);
  const second=(await s.inject('POST','/api/merchant/training-boost/orders',s.merchant.cookie,{garmentIds:[garment()]})).json().order;
  assert.equal((await s.notify(s.notification(recharge.orderNo))).statusCode,204);
  assert.equal((await s.notify(s.notification(second.orderNo,{transaction_id:`WX${recharge.orderNo}`}))).statusCode,400);
  s.state.query='SUCCESS';s.advance(6000);
  assert.equal((await s.inject('GET',`/api/merchant/training-boost/orders/${second.orderNo}`)).json().order.status,'paid');
  const third=(await s.inject('POST','/api/merchant/training-boost/orders',s.merchant.cookie,{garmentIds:[garment()]})).json().order;
  const n=s.notification(third.orderNo);
  assert.equal((await s.h.app.inject({method:'POST',url:'/api/payments/training-boost/wechat/notify',payload:n.raw,headers:n.headers})).statusCode,204);
  const fourth=(await s.inject('POST','/api/merchant/training-boost/orders',s.merchant.cookie,{garmentIds:[garment()]})).json().order;
  s.h.db.prepare(`INSERT INTO recharge_order(order_no,merchant_id,package_id,package_name,amount_fen,points_milli,appid,mchid,created_at,expires_at,next_check_at)
    VALUES(?,?,'x','collision',100,1000,?,?,?, ?,?)`).run(fourth.orderNo,s.merchant.id,s.env.WECHAT_APP_ID,s.env.WECHAT_MCH_ID,s.h.now(),s.h.now()+60000,s.h.now());
  const collision=s.notification(fourth.orderNo);
  assert.equal((await s.notify(collision)).statusCode,400);
  assert.equal((await s.h.app.inject({method:'POST',url:'/api/payments/training-boost/wechat/notify',payload:collision.raw,headers:collision.headers})).statusCode,400);
});

test('mock加速查单过期关闭，管理员不可使用商家模拟付款入口',async t=>{
  const h=await overseasFixture(t,{PAYMENT_MOCK_ENABLED:'1'});
  const order=(await create(h,[h.garment()])).json().order;
  h.advance(16*60000);
  assert.equal((await h.inject('GET',`/api/merchant/training-boost/orders/${order.orderNo}`)).json().order.status,'closed');
  assert.equal((await h.inject('POST',`/api/merchant/training-boost/orders/${order.orderNo}/mock-pay`)).statusCode,409);
  assert.equal((await h.inject('POST',`/api/merchant/training-boost/orders/${order.orderNo}/mock-pay`,undefined,h.admin)).statusCode,403);
});

test('三类订单全局交易号防重：加速→消费与充值、消费→加速',async t=>{
  const h=await overseasFixture(t,{PAYMENT_MOCK_ENABLED:'1'}),ctx=mockContext(h);
  const id=h.garment(),boost=(await create(h,[id])).json().order;
  applyBoostTransaction(ctx,{orderNo:boost.orderNo,appid:'',mchid:'',state:'SUCCESS',total:0,currency:'XXX',transactionId:'GLOBAL-1',paidAt:h.now()});
  const d=h.device();
  const consumer='SC-test-collision';
  h.db.prepare(`INSERT INTO consumer_order(order_no,device_id,request_id,kind,content_id,title_snapshot,amount_fen,appid,mchid,created_at,expires_at,next_check_at)
    VALUES(?,?,?,'online',1,'test',100,'','',?,?,?)`).run(consumer,d.id,'collision',h.now(),h.now()+600000,h.now());
  const transaction={orderNo:consumer,appid:'',mchid:'',state:'SUCCESS',total:100,currency:'CNY',transactionId:'GLOBAL-1',paidAt:h.now()};
  assert.throws(()=>applyConsumerTransaction(ctx,transaction),error=>error.code==='PAYMENT_MISMATCH');
  h.db.prepare(`INSERT INTO recharge_order(order_no,merchant_id,package_id,package_name,amount_fen,points_milli,appid,mchid,created_at,expires_at,next_check_at,provider,currency)
    VALUES('SL-test-collision',?,'mock','test',100,1000,'','',?,?,?,'mock','CNY')`).run(h.merchant.id,h.now(),h.now()+600000,h.now());
  assert.throws(()=>applyTransaction(h.db,{...transaction,orderNo:'SL-test-collision'},h.now()),error=>error.code==='PAYMENT_MISMATCH');
  applyConsumerTransaction(ctx,{...transaction,transactionId:'GLOBAL-2'});
  const next=(await create(h,[h.garment()])).json().order;
  assert.throws(()=>applyBoostTransaction(ctx,{...transaction,orderNo:next.orderNo,currency:'XXX',transactionId:'GLOBAL-2'}),error=>error.code==='PAYMENT_MISMATCH');
  assert.equal(h.db.prepare('SELECT count(*) FROM point_ledger').pluck().get(),0);
});
