import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCipheriv, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import { makeApp, loginAdmin, registerMerchant, approve } from './helpers.js';

/** 本地临时RSA密钥与模拟微信响应，不访问真实商户。 */
export async function setupPayment(extraEnv: Record<string, string> = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-payment-'));
  const merchantKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const providerKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  fs.writeFileSync(path.join(directory, 'merchant.pem'), merchantKeys.privateKey.export({ format: 'pem', type: 'pkcs8' }));
  fs.writeFileSync(path.join(directory, 'wechat.pem'), providerKeys.publicKey.export({ format: 'pem', type: 'spki' }));
  const env = { WECHAT_PAY_ENABLED: '1', WECHAT_APP_ID: 'wx-test-app', WECHAT_MCH_ID: '12345678',
    WECHAT_CERT_SERIAL: 'test-merchant-serial', WECHAT_PRIVATE_KEY_PATH: path.join(directory, 'merchant.pem'),
    WECHAT_PUBLIC_KEY_ID: 'PUB_KEY_ID_TEST', WECHAT_PUBLIC_KEY_PATH: path.join(directory, 'wechat.pem'),
    WECHAT_API_V3_KEY: randomBytes(16).toString('hex'), WECHAT_NOTIFY_URL: 'https://payment.example.test/api/payments/wechat/notify', ...extraEnv };
  let clock = Date.UTC(2026, 9, 30, 8);
  const state = { create: 'ok', query: 'NOTPAY', close: 'ok', refund: 'PROCESSING', corrupt: false, omitAmount: false, calls: [] as string[] };
  const stored = new Map<string, { total: number; appid: string; mchid: string }>();
  const refunds = new Map<string, { out_trade_no: string; out_refund_no: string; amount: { refund: number; total: number; currency: string } }>();
  function headers(raw: string) {
    const timestamp = String(Math.floor(clock / 1000)), nonce = randomBytes(12).toString('hex');
    return { 'content-type': 'application/json', 'wechatpay-timestamp': timestamp, 'wechatpay-nonce': nonce,
      'wechatpay-serial': env.WECHAT_PUBLIC_KEY_ID, 'wechatpay-signature': sign('RSA-SHA256',
        Buffer.from(`${timestamp}\n${nonce}\n${raw}\n`), providerKeys.privateKey).toString('base64') };
  }
  function transaction(orderNo: string, overrides: Record<string, unknown> = {}) {
    const order = stored.get(orderNo);
    if (!order) throw new Error('Missing mock payment order');
    return { appid: order.appid, mchid: order.mchid, out_trade_no: orderNo,
      transaction_id: `WX${orderNo}`, trade_state: state.query, success_time: new Date(clock).toISOString(),
      ...(state.omitAmount ? {} : { amount: { total: order.total, currency: 'CNY' } }), ...overrides };
  }
  let sessionSeq = 0;
  const h = await makeApp({ env, fetchImpl: async (input: string, init: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === 'test-characters.cos.ap-test.myqcloud.com') {
      state.calls.push(`${init.method} ${url.pathname}`);
      return new Response(null, { status: 200 });
    }
    if (url.hostname === 'xmax.example.test') {
      state.calls.push(`${init.method} ${url.pathname}`);
      if (url.pathname.endsWith('/cos/sts')) return Response.json({ code: 0, data: {
        credentials: { accessKeyId:'mock-key',secretAccessKey:'mock-secret',sessionToken:'mock-token' },
        bucket:'test-characters',region:'ap-test',prefix:'characters/',
      } });
      if (url.pathname.endsWith('/session') && init.method === 'POST') {
        return Response.json({ success: true, data: { sessionUid: `char-sess-${++sessionSeq}` } });
      }
      if (url.pathname.includes('/session/')) {
        return Response.json({ success: true, data: {} });
      }
      return Response.json({ code: 0, data: { temporaryApiKey: 'test-character-key', expireTimestamp: new Date(clock + 60000).toISOString() } });
    }
    const authorization = String(new Headers(init.headers).get('Authorization'));
    const parts = Object.fromEntries([...authorization.matchAll(/(\w+)="([^"]*)"/g)].map(m => [m[1], m[2]]));
    const body = typeof init.body === 'string' ? init.body : '';
    assert.equal(parts.mchid, env.WECHAT_MCH_ID);
    assert.equal(new Headers(init.headers).get('Wechatpay-Serial'), env.WECHAT_PUBLIC_KEY_ID);
    assert.ok(verify('RSA-SHA256', Buffer.from(`${init.method}\n${url.pathname}${url.search}\n${parts.timestamp}\n${parts.nonce_str}\n${body}\n`),
      merchantKeys.publicKey, Buffer.from(parts.signature, 'base64')), '商户请求签名必须可验证');
    state.calls.push(`${init.method} ${url.pathname}`);
    let raw = '', status = 200;
    if (url.pathname.endsWith('/native')) {
      const p: { out_trade_no: string; appid: string; mchid: string; time_expire?: string; amount: { total: number; currency?: string } } = JSON.parse(body);
      assert.match(p.time_expire ?? '', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/, '微信下单 time_expire 必须为无毫秒 RFC 3339 格式');
      assert.equal(p.amount.currency, 'CNY');
      if (state.create === 'network_fail') throw new Error('mock network fail before provider accepted');
      stored.set(p.out_trade_no, { total: p.amount.total, appid: p.appid, mchid: p.mchid });
      if (state.create === 'timeout') throw new Error('mock timeout after provider accepted');
      raw = JSON.stringify({ code_url: `weixin://wxpay/bizpayurl?pr=${p.out_trade_no}` });
    } else if (url.pathname.startsWith('/v3/refund/domestic/refunds')) {
      if (state.refund === 'timeout') throw new Error('mock refund timeout');
      if (init.method === 'POST') {
        const p: { out_trade_no: string; out_refund_no: string; amount: { refund: number; total: number; currency: string } } = JSON.parse(body);
        refunds.set(p.out_refund_no, p);
      }
      const refundNo = init.method === 'POST' ? JSON.parse(body).out_refund_no : url.pathname.split('/').at(-1);
      const refund = refunds.get(refundNo);
      if (!refund) throw new Error('Missing mock refund');
      raw = JSON.stringify({ ...refund, refund_id: `WX${refundNo}`, status: state.refund,
        ...(state.refund === 'SUCCESS' ? { success_time: new Date(clock).toISOString() } : {}) });
    } else if (url.pathname.endsWith('/close')) {
      if (state.close === 'timeout') throw new Error('mock close timeout');
      status = 204;
    } else {
      const orderNo = url.pathname.split('/').at(-1);
      if (!orderNo) throw new Error('Missing order number');
      if (state.query === 'timeout') throw new Error('mock query timeout');
      if (state.query === 'ORDER_NOT_EXIST') { raw = '{"code":"ORDER_NOT_EXIST"}'; status = 404; }
      else raw = JSON.stringify(transaction(orderNo));
    }
    const signed = headers(raw);
    if (state.corrupt) signed['wechatpay-signature'] = 'AAAA';
    return new Response(status === 204 ? null : raw, { status, headers: signed });
  } });
  const admin = await loginAdmin(h.app);
  const merchant = await registerMerchant(h.app);
  await approve(h.app, admin, merchant.id);
  const inject = (method: string, url: string, cookie: string | null = merchant.cookie, payload?: object) =>
    h.app.inject({ method, url, headers: cookie ? { cookie } : {}, payload });
  const enabledPackage = { id: 'compute-1h', name: '1小时算力', amountFen: 3900, pointsMilli: 60000, enabled: true };
  const enabled = await inject('PUT', '/api/admin/points/config', admin, { rechargePackages: [enabledPackage] });
  assert.equal(enabled.statusCode, 200, enabled.body);
  async function create() {
    const r = await inject('POST', '/api/merchant/recharge/orders', merchant.cookie, { packageId: 'compute-1h' });
    assert.equal(r.statusCode, 200, r.body);
    return r.json().order;
  }
  function notification(orderNo: string, overrides: Record<string, unknown> = {}) {
    const data = JSON.stringify(transaction(orderNo, { trade_state: 'SUCCESS', ...overrides }));
    const nonce = randomBytes(6).toString('hex'), aad = 'transaction';
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(env.WECHAT_API_V3_KEY), Buffer.from(nonce));
    cipher.setAAD(Buffer.from(aad));
    const ciphertext = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]).toString('base64');
    const raw = JSON.stringify({ event_type: 'TRANSACTION.SUCCESS', resource_type: 'encrypt-resource',
      resource: { original_type: 'transaction', algorithm: 'AEAD_AES_256_GCM', nonce, associated_data: aad, ciphertext } });
    return { raw, headers: headers(raw) };
  }
  const notify = (n: ReturnType<typeof notification>) => h.app.inject({
    method: 'POST', url: '/api/payments/wechat/notify', payload: n.raw, headers: n.headers,
  });
  return { h, admin, merchant, inject, create, state, enabledPackage, transaction, notification, notify, headers, env,
    balance: () => h.db.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').pluck().get(merchant.id),
    advance(ms: number) { h.advance(ms); clock += ms; },
    async close() { await h.close(); fs.rmSync(directory, { recursive: true, force: true }); },
  };
}
