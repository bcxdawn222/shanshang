import fs from 'node:fs';
import { createDecipheriv, createPrivateKey, createPublicKey, randomBytes, sign, verify } from 'node:crypto';
import { HttpError } from '../lib/http.js';
import type { Transaction, WechatConfig } from './types.ts';
import type { ChannelOrder, RefundResult } from '../consumer/types.ts';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
const invalid = (status = 400) => new HttpError(status, 'PAYMENT_INVALID', '支付报文不正确');
const formatWechatExpire = (ms: number) => `${new Date(ms + 8 * 3600_000).toISOString().slice(0, 19)}+08:00`;

/** 只在微信协议入口解析外部数据，内部统一使用 Transaction。 */
export function parseTransaction(value: unknown): Transaction {
  if (!record(value)) throw invalid();
  if (typeof value.appid !== 'string' || typeof value.mchid !== 'string' ||
      typeof value.out_trade_no !== 'string' || typeof value.trade_state !== 'string') throw invalid();
  let total: number | null = null, currency: string | null = null;
  if (value.amount !== undefined) {
    if (!record(value.amount)) throw invalid();
    if (value.amount.total !== undefined) {
      if (typeof value.amount.total !== 'number' || !Number.isSafeInteger(value.amount.total) || value.amount.total <= 0) throw invalid();
      total = value.amount.total;
    }
    if (value.amount.currency !== undefined) {
      if (typeof value.amount.currency !== 'string') throw invalid();
      currency = value.amount.currency;
    }
  }
  const paidAt = typeof value.success_time === 'string' ? Date.parse(value.success_time) : null;
  const transactionId = typeof value.transaction_id === 'string' ? value.transaction_id : null;
  if (value.trade_state === 'SUCCESS' && (!transactionId || !Number.isFinite(paidAt) || total === null || currency === null)) throw invalid();
  return { appid: value.appid, mchid: value.mchid, orderNo: value.out_trade_no, state: value.trade_state,
    total, currency, paidAt, transactionId };
}

function parseRefund(value: unknown): RefundResult {
  if (!record(value) || typeof value.out_refund_no !== 'string' || typeof value.refund_id !== 'string' ||
      typeof value.out_trade_no !== 'string' || !record(value.amount) ||
      !Number.isSafeInteger(value.amount.refund) || typeof value.amount.refund !== 'number' ||
      value.amount.refund <= 0 || value.amount.currency !== 'CNY' ||
      !['PROCESSING', 'SUCCESS', 'CLOSED', 'ABNORMAL'].some(s => s === value.status)) throw invalid();
  const succeededAt = typeof value.success_time === 'string' ? Date.parse(value.success_time) : null;
  if (value.status === 'SUCCESS' && !Number.isFinite(succeededAt)) throw invalid();
  const status = value.status === 'SUCCESS' ? 'success' : value.status === 'CLOSED' ? 'closed' :
    value.status === 'ABNORMAL' ? 'abnormal' : 'processing';
  return { refundNo: value.out_refund_no, providerRefundId: value.refund_id, orderNo: value.out_trade_no,
    amountFen: value.amount.refund, currency: 'CNY', status, succeededAt };
}

export function createWechat(config: WechatConfig, fetchImpl: typeof fetch, now: () => number) {
  const fields = { WECHAT_APP_ID: config.appid, WECHAT_MCH_ID: config.mchid,
    WECHAT_CERT_SERIAL: config.serial, WECHAT_PRIVATE_KEY_PATH: config.privateKeyPath,
    WECHAT_PUBLIC_KEY_ID: config.publicKeyId, WECHAT_PUBLIC_KEY_PATH: config.publicKeyPath,
    WECHAT_API_V3_KEY: config.apiV3Key, WECHAT_NOTIFY_URL: config.notifyUrl };
  const missing = Object.entries(fields).filter(([, v]) => !v).map(([k]) => k);
  if (config.apiV3Key && Buffer.byteLength(config.apiV3Key) !== 32) missing.push('WECHAT_API_V3_KEY_INVALID');
  if (config.notifyUrl && !/^https:\/\/[^?#\s]+$/.test(config.notifyUrl)) missing.push('WECHAT_NOTIFY_URL_INVALID');
  // 文件配置错误在启动时显式报错，避免产生无法验证或恢复的支付单。
  const privateKey = config.privateKeyPath ? createPrivateKey(fs.readFileSync(config.privateKeyPath)) : null;
  const publicKey = config.publicKeyPath ? createPublicKey(fs.readFileSync(config.publicKeyPath)) : null;
  if (privateKey && (privateKey.asymmetricKeyType !== 'rsa' || (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048))
    throw new Error('WECHAT_PRIVATE_KEY_PATH requires RSA >= 2048');
  if (publicKey && (publicKey.asymmetricKeyType !== 'rsa' || (publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048))
    throw new Error('WECHAT_PUBLIC_KEY_PATH requires RSA >= 2048');
  const status = () => ({ configured: missing.length === 0, enabled: config.enabled, missing });
  function requireConfigured() {
    if (missing.length) throw new HttpError(503, 'PAYMENT_NOT_CONFIGURED', '在线支付尚未配置');
  }
  function verifyMessage(raw: string, headers: Headers, statusCode = 401) {
    requireConfigured();
    const timestamp = headers.get('wechatpay-timestamp') ?? '';
    const nonce = headers.get('wechatpay-nonce') ?? '';
    const signature = headers.get('wechatpay-signature') ?? '';
    if (!/^\d+$/.test(timestamp) || Math.abs(now() / 1000 - Number(timestamp)) > 300 ||
        !nonce || headers.get('wechatpay-serial') !== config.publicKeyId ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(signature) || !publicKey ||
        !verify('RSA-SHA256', Buffer.from(`${timestamp}\n${nonce}\n${raw}\n`), publicKey, Buffer.from(signature, 'base64'))) {
      throw new HttpError(statusCode, 'PAYMENT_SIGNATURE', '支付签名校验失败');
    }
  }
  async function request(method: string, urlPath: string, payload?: object): Promise<unknown> {
    requireConfigured();
    if (!privateKey) throw new Error('Payment private key missing');
    const body = payload ? JSON.stringify(payload) : '';
    const nonce = randomBytes(16).toString('hex');
    const timestamp = String(Math.floor(now() / 1000));
    const signature = sign('RSA-SHA256', Buffer.from(`${method}\n${urlPath}\n${timestamp}\n${nonce}\n${body}\n`), privateKey).toString('base64');
    let response: Response;
    let raw: string;
    try {
      response = await fetchImpl(`https://api.mch.weixin.qq.com${urlPath}`, {
        method, headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Wechatpay-Serial': config.publicKeyId,
          Authorization: `WECHATPAY2-SHA256-RSA2048 mchid="${config.mchid}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${config.serial}",signature="${signature}"` },
        body: body || undefined, signal: AbortSignal.timeout(8000), redirect: 'error',
      });
      raw = await response.text();
    } catch {
      throw new HttpError(502, 'PAYMENT_UNCERTAIN', '支付渠道暂未响应，请在原订单核验，勿重复支付');
    }
    if (!response.ok && !response.headers.get('wechatpay-signature')) {
      throw new HttpError(502, 'PAYMENT_UNCERTAIN', '支付渠道暂未响应，请在原订单核验，勿重复支付');
    }
    verifyMessage(raw, response.headers, 502);
    let parsed: unknown = null;
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw invalid(502);
      }
    }
    if (!response.ok) {
      // 仅透出已验签的渠道错误码，不记录完整报文或个人资料。
      const code = record(parsed) && typeof parsed.code === 'string' ? parsed.code : 'UNKNOWN';
      throw new HttpError(502, code === 'ORDER_NOT_EXIST' ? 'PAYMENT_ORDER_NOT_EXIST' : 'PAYMENT_CHANNEL_ERROR',
        '支付渠道处理未完成，请核验原订单');
    }
    return parsed;
  }
  return {
    config, status,
    async create(order: ChannelOrder) {
      if (!config.enabled) throw new HttpError(503, 'PAYMENT_DISABLED', '在线支付未启用');
      const data = await request('POST', '/v3/pay/transactions/native', {
        appid: order.appid, mchid: order.mchid, description: order.description, out_trade_no: order.orderNo,
        time_expire: formatWechatExpire(order.expiresAt), notify_url: config.notifyUrl,
        amount: { total: order.amountFen, currency: 'CNY' },
      });
      if (!record(data) || typeof data.code_url !== 'string' || !/^weixin:\/\/wxpay\/\S+$/.test(data.code_url)) throw invalid(502);
      return data.code_url;
    },
    async query(orderNo: string) {
      return parseTransaction(await request('GET',
        `/v3/pay/transactions/out-trade-no/${encodeURIComponent(orderNo)}?mchid=${encodeURIComponent(config.mchid)}`));
    },
    async close(orderNo: string) {
      await request('POST', `/v3/pay/transactions/out-trade-no/${encodeURIComponent(orderNo)}/close`, { mchid: config.mchid });
    },
    async refund(input: { orderNo: string; refundNo: string; amountFen: number; reason: string }) {
      return parseRefund(await request('POST', '/v3/refund/domestic/refunds', {
        out_trade_no: input.orderNo, out_refund_no: input.refundNo, reason: input.reason,
        amount: { refund: input.amountFen, total: input.amountFen, currency: 'CNY' },
      }));
    },
    async queryRefund(refundNo: string) {
      return parseRefund(await request('GET', `/v3/refund/domestic/refunds/${encodeURIComponent(refundNo)}`));
    },
    notification(raw: string, headers: Headers) {
      verifyMessage(raw, headers, 401);
      let envelope: unknown;
      try {
        envelope = JSON.parse(raw);
      } catch {
        throw invalid();
      }
      if (!record(envelope) || envelope.event_type !== 'TRANSACTION.SUCCESS' ||
          envelope.resource_type !== 'encrypt-resource' || !record(envelope.resource)) throw invalid();
      const r = envelope.resource;
      if (r.algorithm !== 'AEAD_AES_256_GCM' || r.original_type !== 'transaction' ||
          typeof r.ciphertext !== 'string' || typeof r.nonce !== 'string' ||
          (r.associated_data !== undefined && typeof r.associated_data !== 'string')) throw invalid();
      let data: unknown;
      try {
        const encrypted = Buffer.from(r.ciphertext, 'base64');
        const decipher = createDecipheriv('aes-256-gcm', Buffer.from(config.apiV3Key), Buffer.from(r.nonce));
        decipher.setAuthTag(encrypted.subarray(-16));
        decipher.setAAD(Buffer.from(r.associated_data ?? ''));
        data = JSON.parse(Buffer.concat([decipher.update(encrypted.subarray(0, -16)), decipher.final()]).toString('utf8'));
      } catch {
        throw invalid();
      }
      const result = parseTransaction(data);
      if (result.state !== 'SUCCESS') throw invalid();
      return result;
    },
  };
}
