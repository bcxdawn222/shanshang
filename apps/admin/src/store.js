import { reactive } from 'vue';
import { parseEdition } from './api/overseas';
import { parseFeatures } from './api/features';
import { ApiError, api, bumpSessionEpoch } from './api.js';

/** 全局状态：当前账号 + 平台设置（平台名、Logo、登录背景） */
export const store = reactive({
  account: null,
  loaded: false,
  edition: parseEdition(undefined),
  /** 商家的增值服务开通情况（总后台账号为 null） */
  features: null,
  settings: { platformName: '闪裳Live', logoUrl: '', loginBgUrl: '' },
});

export async function loadMe() {
  try {
    const response = await api('auth/me');
    const edition = parseEdition(response.edition);
    store.account = response.account;
    store.edition = edition;
    store.features = parseFeatures(response.features);
    store.loaded = true;
  } catch (e) {
    // 仅在明确未登录（401）时确认会话为空；网络超时/5xx 保留 loaded=false 以便后续路由重新探测
    if (e instanceof ApiError && e.status === 401) {
      store.account = null;
      store.edition = parseEdition(undefined);
      store.features = null;
      store.loaded = true;
    } else if (!(e instanceof ApiError)) {
      throw e;
    }
  }
  return store.account;
}

export async function loadPublicSettings() {
  try {
    Object.assign(store.settings, await api('settings/public'));
    document.title = `${store.settings.platformName} 后台`;
  } catch {
    // 拿不到就用默认值
  }
}

export async function logout() {
  bumpSessionEpoch();
  try {
    await api('auth/logout', { method: 'POST' });
  } finally {
    bumpSessionEpoch();
    store.account = null;
    store.edition = parseEdition(undefined);
    store.features = null;
    store.loaded = true;
  }
}

export const STATUS_TEXT = {
  pending: '待审核',
  approved: '已通过',
  rejected: '已驳回',
  disabled: '已停用',
  bound: '已绑定',
};

export const STATUS_TAG = {
  pending: 'warning',
  approved: 'success',
  rejected: 'danger',
  disabled: 'info',
  bound: 'success',
};

/** 积分流水类型（接口约定 Phase 3 §1） */
export const LEDGER_TYPE_TEXT = {
  ADMIN_ADD: '平台加积分',
  ADMIN_DEDUCT: '平台扣积分',
  TRYON_CONSUME: '试穿消耗',
  REFUND: '退还',
};

export const LEDGER_TYPE_TAG = {
  ADMIN_ADD: 'success',
  ADMIN_DEDUCT: 'warning',
  TRYON_CONSUME: 'info',
  REFUND: 'primary',
};

/** 快照状态（接口约定 Phase 5 §4）；pending 为照片生成中（不可核销），作废（预约 10 分钟未上传）按 expired 返回 */
export const SNAPSHOT_STATE_TEXT = {
  valid: '可核销',
  pending: '生成中',
  redeemed: '已核销',
  expired: '已过期',
};

export const SNAPSHOT_STATE_TAG = {
  valid: 'success',
  pending: 'primary',
  redeemed: 'info',
  expired: 'warning',
};

/** 留言反馈状态（SET-07） */
export const FEEDBACK_STATUS_TEXT = {
  pending: '待处理',
  replied: '已回复',
};

export const FEEDBACK_STATUS_TAG = {
  pending: 'warning',
  replied: 'success',
};

/** 毫秒时长 → 时:分:秒 */
export function fmtDuration(ms) {
  const total = Math.max(Math.floor((ms || 0) / 1000), 0);
  const p = (n) => String(n).padStart(2, '0');
  return `${Math.floor(total / 3600)}:${p(Math.floor((total % 3600) / 60))}:${p(total % 60)}`;
}

/** 积分显示：保留 2 位小数；signed 时正数带 + */
export function fmtPoints(v, signed = false) {
  const n = Number(v ?? 0);
  const s = n.toFixed(2);
  return signed && n > 0 ? `+${s}` : s;
}

export function fmtTime(ms) {
  if (!ms) return '-';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
