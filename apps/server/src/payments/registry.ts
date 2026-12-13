import { HttpError } from '../lib/http.js';
import { createFactoryQr } from './factoryQr.ts';
import { createOverseasGateway } from './overseasGateway.ts';
import type { PaymentContext, PaymentRegistry, PaymentSettings } from './types.ts';

export function createPaymentRegistry(config: PaymentSettings, payment: PaymentContext['payment']): PaymentRegistry {
  return {
    wechat: {
      id: 'wechat', status: () => ({ ...payment.status(), provider: 'wechat', integrated: true, currencies: ['CNY'] }),
      async create(input) {
        if (input.currency !== 'CNY') throw new HttpError(400, 'PAYMENT_MISMATCH', '微信支付仅支持 CNY');
        return { qrUrl: await payment.create({ orderNo: input.orderNo, description: input.description,
          amountFen: input.amountMinor, expiresAt: input.expiresAt, appid: payment.config.appid, mchid: payment.config.mchid }), checkoutUrl: null };
      },
      query: orderNo => payment.query(orderNo), close: orderNo => payment.close(orderNo),
      notification: (raw, headers) => payment.notification(raw, headers),
    },
    overseas_gateway: createOverseasGateway(config.paymentProviders.OVERSEAS),
    factory_qr: createFactoryQr(config.paymentProviders.FACTORY),
    mock: {
      id: 'mock',
      status: () => ({ provider: 'mock', configured: true, enabled: config.paymentMockEnabled, integrated: true, missing: [], currencies: ['XXX'] }),
      async create(input) {
        if (!config.paymentMockEnabled) throw new HttpError(503, 'PAYMENT_NOT_CONFIGURED', '模拟支付未启用');
        return { qrUrl: `mock://pay/${input.orderNo}`, checkoutUrl: null };
      },
      async query(orderNo) { return { orderNo, appid: '', mchid: '', state: 'NOTPAY', total: null, currency: null, transactionId: null, paidAt: null }; },
      async close() {},
      notification() { throw new HttpError(400, 'PAYMENT_MISMATCH', '模拟支付不接受外部通知'); },
    },
  };
}
