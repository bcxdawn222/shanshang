import type { Db } from '../payments/types.ts';
import { HttpError } from './http.js';

/** 按小时计费：时长挂在设备上，赠送与充值分开记；开始试穿扣 1 小时，管 60 分钟（spec/changes/hourly-channel-billing） */
export const WINDOW_MS = 60 * 60_000;
export const GIFT_HOURS = 1;
/** 余额为 0 时，窗口只剩这么久就在试穿画面上弹收款码 */
export const PROMPT_BEFORE_MS = 5 * 60_000;

export type Bucket = 'gift' | 'paid';
export type BillingMode = 'hourly' | 'points';
export interface BillingOptions { domesticBilling: BillingMode; siteUiMode: 'domestic' | 'overseas' }
export type WindowResult =
  | { ok: true; charged: Bucket | 'demo' | null; windowEndsAt: number }
  | { ok: false; code: 'HOURS_EXHAUSTED' };
export interface HoursView {
  deviceId: number;
  merchantId: number | null;
  isDemo: boolean;
  giftHours: number;
  paidHours: number;
  totalHours: number;
  windowEndsAt: number | null;
  windowActive: boolean;
  windowRemainingMs: number;
  promptRecharge: boolean;
}

interface DeviceRow { id: number; merchant_id: number | null; is_demo: number; ui_mode: string | null }
interface AccountRow {
  device_id: number;
  merchant_id: number | null;
  gift_hours: number;
  paid_hours: number;
  window_ends_at: number | null;
  gift_granted_at: number | null;
}
interface LedgerInput {
  deviceId: number;
  merchantId: number | null;
  type: 'GIFT' | 'RECHARGE' | 'CONSUME' | 'ADJUST';
  bucket: Bucket | 'demo';
  hours: number;
  giftAfter: number;
  paidAfter: number;
  orderNo?: string | null;
  rtSessionId?: string | null;
  windowEndsAt?: number | null;
  note?: string;
  actorId?: number | null;
  detail?: LedgerDetail;
  now: number;
}
/** 人工调整的来源与线下收款信息（迁移 036）；系统记账不填 */
export interface LedgerDetail { source: string; amountFen: number | null; payMethod: string; voucherNo: string }

function loadDevice(db: Db, deviceId: number): DeviceRow {
  const device = db.prepare<DeviceRow>(
    `SELECT d.id, d.merchant_id, d.is_demo, m.ui_mode
       FROM device d LEFT JOIN merchant m ON m.account_id = d.merchant_id
      WHERE d.id = ?`,
  ).get(deviceId);
  if (!device) throw new HttpError(404, 'DEVICE_NOT_FOUND', '设备不存在');
  return device;
}

function appendLedger(db: Db, e: LedgerInput): void {
  db.prepare(
    `INSERT INTO hour_ledger
      (device_id, merchant_id, type, bucket, hours, gift_after, paid_after, order_no, rt_session_id, window_ends_at, note, actor_id,
       source, amount_fen, pay_method, voucher_no, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(e.deviceId, e.merchantId, e.type, e.bucket, e.hours, e.giftAfter, e.paidAfter, e.orderNo ?? null,
    e.rtSessionId ?? null, e.windowEndsAt ?? null, e.note ?? '', e.actorId ?? null,
    e.detail?.source ?? '', e.detail?.amountFen ?? null, e.detail?.payMethod ?? '', e.detail?.voucherNo ?? '', e.now);
}

function saveAccount(db: Db, a: AccountRow, now: number): void {
  db.prepare(
    `UPDATE device_hours
        SET merchant_id = ?, gift_hours = ?, paid_hours = ?, window_ends_at = ?, gift_granted_at = ?, updated_at = ?
      WHERE device_id = ?`,
  ).run(a.merchant_id, a.gift_hours, a.paid_hours, a.window_ends_at, a.gift_granted_at, now, a.device_id);
}

/**
 * 计费选项，都来自设置表（与 garments.js 的 HOURLY_SCOPE_SQL 同口径）：
 * domestic_billing 为全站开关（迁移 035 默认 hourly）；admin_ui_mode 为 overseas 时整站按积分
 */
export function billingOptions(db: Db): BillingOptions {
  const read = (key: string) => db.prepare<{ value: string }>('SELECT value FROM setting WHERE key = ?').get(key)?.value;
  return {
    domesticBilling: read('domestic_billing') === 'hourly' ? 'hourly' : 'points',
    siteUiMode: read('admin_ui_mode') === 'overseas' ? 'overseas' : 'domestic',
  };
}

/** 这台设备按小时还是按积分计费：全站开关为 hourly、国内站、设备已绑国内商家才按小时 */
export function billingModeForDevice(db: Db, opts: BillingOptions, deviceId: number): BillingMode {
  if (opts.domesticBilling !== 'hourly' || opts.siteUiMode === 'overseas') return 'points';
  const device = db.prepare<DeviceRow>(
    `SELECT d.id, d.merchant_id, d.is_demo, m.ui_mode
       FROM device d LEFT JOIN merchant m ON m.account_id = d.merchant_id
      WHERE d.id = ?`,
  ).get(deviceId);
  if (!device || device.merchant_id === null || device.ui_mode !== 'domestic') return 'points';
  return 'hourly';
}

/**
 * 取设备的时长账户，没有就建。第一次属于国内商家（非演示机）时送 1 小时，一台设备只送一次；
 * 设备换到另一个商家时清零（记 ADJUST），避免 A 商家卖出的时长被 B 商家用
 */
export function ensureAccount(db: Db, deviceId: number, now: number): AccountRow {
  return db.transaction(() => {
    const device = loadDevice(db, deviceId);
    let account = db.prepare<AccountRow>('SELECT * FROM device_hours WHERE device_id = ?').get(deviceId);
    if (!account) {
      db.prepare('INSERT INTO device_hours (device_id, merchant_id, updated_at) VALUES (?, ?, ?)')
        .run(deviceId, device.merchant_id, now);
      account = db.prepare<AccountRow>('SELECT * FROM device_hours WHERE device_id = ?').get(deviceId)!;
    }
    if (account.merchant_id !== device.merchant_id) {
      const oldMerchant = account.merchant_id;
      for (const bucket of ['gift', 'paid'] as const) {
        const key = bucket === 'gift' ? 'gift_hours' : 'paid_hours';
        const had = account[key];
        if (had <= 0) continue;
        account = { ...account, [key]: 0 };
        appendLedger(db, {
          deviceId, merchantId: oldMerchant, type: 'ADJUST', bucket, hours: -had,
          giftAfter: account.gift_hours, paidAfter: account.paid_hours, note: '设备换绑商家，时长清零', now,
        });
      }
      account = { ...account, merchant_id: device.merchant_id, window_ends_at: null };
      saveAccount(db, account, now);
    }
    if (account.gift_granted_at === null && device.merchant_id !== null && device.ui_mode === 'domestic' && !device.is_demo) {
      account = { ...account, gift_hours: account.gift_hours + GIFT_HOURS, gift_granted_at: now };
      saveAccount(db, account, now);
      appendLedger(db, {
        deviceId, merchantId: device.merchant_id, type: 'GIFT', bucket: 'gift', hours: GIFT_HOURS,
        giftAfter: account.gift_hours, paidAfter: account.paid_hours, note: '新设备赠送', now,
      });
    }
    return account;
  })();
}

export function hoursView(db: Db, deviceId: number, now: number): HoursView {
  const account = ensureAccount(db, deviceId, now);
  const isDemo = Boolean(loadDevice(db, deviceId).is_demo);
  const totalHours = account.gift_hours + account.paid_hours;
  const windowActive = account.window_ends_at !== null && now < account.window_ends_at;
  const windowRemainingMs = windowActive ? account.window_ends_at! - now : 0;
  return {
    deviceId,
    merchantId: account.merchant_id,
    isDemo,
    giftHours: account.gift_hours,
    paidHours: account.paid_hours,
    totalHours,
    windowEndsAt: account.window_ends_at,
    windowActive,
    windowRemainingMs,
    promptRecharge: !isDemo && totalHours === 0 && windowActive && windowRemainingMs <= PROMPT_BEFORE_MS,
  };
}

/** 能否开始一次试穿：演示机、窗口未到点、或还有余额 */
export function canStart(db: Db, deviceId: number, now: number): boolean {
  const v = hoursView(db, deviceId, now);
  return v.isDemo || v.windowActive || v.totalHours > 0;
}

/** 确保当前有计费窗口：窗口内不扣；到点先扣赠送再扣充值，开新的 60 分钟；没余额拒绝。演示机只记使用不扣 */
export function ensureWindow(db: Db, input: { deviceId: number; now: number; rtSessionId: string | null }): WindowResult {
  return db.transaction((): WindowResult => {
    const { deviceId, now } = input;
    const account = ensureAccount(db, deviceId, now);
    if (account.window_ends_at !== null && now < account.window_ends_at) {
      return { ok: true, charged: null, windowEndsAt: account.window_ends_at };
    }
    const windowEndsAt = now + WINDOW_MS;
    if (loadDevice(db, deviceId).is_demo) {
      saveAccount(db, { ...account, window_ends_at: windowEndsAt }, now);
      appendLedger(db, {
        deviceId, merchantId: account.merchant_id, type: 'CONSUME', bucket: 'demo', hours: 0,
        giftAfter: account.gift_hours, paidAfter: account.paid_hours, rtSessionId: input.rtSessionId, windowEndsAt, now,
      });
      return { ok: true, charged: 'demo', windowEndsAt };
    }
    const bucket: Bucket | null = account.gift_hours > 0 ? 'gift' : account.paid_hours > 0 ? 'paid' : null;
    if (!bucket) return { ok: false, code: 'HOURS_EXHAUSTED' };
    const next: AccountRow = {
      ...account,
      gift_hours: account.gift_hours - (bucket === 'gift' ? 1 : 0),
      paid_hours: account.paid_hours - (bucket === 'paid' ? 1 : 0),
      window_ends_at: windowEndsAt,
    };
    saveAccount(db, next, now);
    appendLedger(db, {
      deviceId, merchantId: account.merchant_id, type: 'CONSUME', bucket, hours: -1,
      giftAfter: next.gift_hours, paidAfter: next.paid_hours, rtSessionId: input.rtSessionId, windowEndsAt, now,
    });
    return { ok: true, charged: bucket, windowEndsAt };
  })();
}

/** 加减时长：充值（按订单号去重）、人工调整、人工赠送。不能扣成负数 */
export function addHours(db: Db, input: {
  deviceId: number;
  bucket: Bucket;
  hours: number;
  type: 'RECHARGE' | 'ADJUST' | 'GIFT';
  orderNo?: string | null;
  note?: string;
  actorId?: number | null;
  detail?: LedgerDetail;
  now: number;
}): { duplicate: boolean; giftHours: number; paidHours: number } {
  if (!Number.isSafeInteger(input.hours) || input.hours === 0) {
    throw new HttpError(400, 'HOURS_INVALID', '小时数必须是非 0 整数');
  }
  if (input.type !== 'ADJUST' && input.hours < 0) throw new HttpError(400, 'HOURS_INVALID', '只有人工调整可以扣时长');
  return db.transaction(() => {
    if (input.orderNo) {
      const seen = db.prepare<{ id: number }>('SELECT id FROM hour_ledger WHERE order_no = ?').get(input.orderNo);
      if (seen) {
        const a = ensureAccount(db, input.deviceId, input.now);
        return { duplicate: true, giftHours: a.gift_hours, paidHours: a.paid_hours };
      }
    }
    const account = ensureAccount(db, input.deviceId, input.now);
    const key = input.bucket === 'gift' ? 'gift_hours' : 'paid_hours';
    const after = account[key] + input.hours;
    if (after < 0) throw new HttpError(409, 'HOURS_INSUFFICIENT', '时长不足，不能扣成负数');
    const next = { ...account, [key]: after };
    saveAccount(db, next, input.now);
    appendLedger(db, {
      deviceId: input.deviceId, merchantId: account.merchant_id, type: input.type, bucket: input.bucket, hours: input.hours,
      giftAfter: next.gift_hours, paidAfter: next.paid_hours, orderNo: input.orderNo ?? null, note: input.note ?? '',
      actorId: input.actorId ?? null, detail: input.detail, now: input.now,
    });
    return { duplicate: false, giftHours: next.gift_hours, paidHours: next.paid_hours };
  })();
}
