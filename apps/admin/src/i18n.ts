import { computed, ref } from 'vue';
import type { LocaleCode } from '../../../packages/shared/src/units.ts';

const STORAGE_KEY = 'shanshang.admin-locale.v1';

function readInitial(): LocaleCode {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

export const adminLocale = ref<LocaleCode>(readInitial());
export const isAdminEn = computed(() => adminLocale.value === 'en');

export function setAdminLocale(next: LocaleCode): void {
  adminLocale.value = next;
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = next === 'en' ? 'en' : 'zh-CN';
  }
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* ignore */
  }
}

export function toggleAdminLocale(): void {
  setAdminLocale(adminLocale.value === 'en' ? 'zh' : 'en');
}

export function at(zh: string, en: string): string {
  return adminLocale.value === 'en' ? en : zh;
}

const CAT_EN: Record<string, string> = {
  连衣裙: 'Dress',
  T恤: 'T-Shirt',
  衬衫: 'Shirt',
  外套: 'Outerwear',
  毛衣: 'Knitwear',
  卫衣: 'Hoodie',
  西装: 'Blazer',
  风衣: 'Trench Coat',
  裤装: 'Pants',
  半身裙: 'Skirt',
};

export function trCategoryName(name?: string | null): string {
  const clean = String(name || '').trim();
  if (!clean || adminLocale.value !== 'en') return clean;
  return CAT_EN[clean] || clean;
}

const TITLE_EN: Record<string, string> = {
  服饰上传: 'Upload Garments',
  积分看板与充值: 'Points & Recharge',
  加速训练: 'Fast-Track Training',
  海外与加速配置: 'Overseas & Fast-Track Settings',
  修改密码: 'Password',
  积分与充值: 'Points & Recharge',
  工作台: 'Dashboard',
  商家与服饰: 'Merchants & Catalog',
  商家管理: 'Merchants',
  服饰审核: 'Garment Review',
  服饰管理: 'Garment Management',
  增值服务: 'Value-added Services',
  店铺资料: 'Store Profile',
  标签字典: 'Dictionaries',
  设备与投放: 'Devices & Ads',
  设备管理: 'Devices',
  广告素材: 'Ad Media',
  播放列表: 'Playlists',
  角色广告浮窗: 'Character Float Ads',
  内容运营: 'Content Ops',
  热门榜: 'Trending',
  短剧专题: 'Drama Themes',
  玩法配置: 'Interactive Config',
  线上款式与角色: 'Online & Characters',
  品牌尺码表: 'Brand Size Charts',
  积分与核销: 'Points & Orders',
  积分管理: 'Points',
  顾客订单与结算: 'Consumer Orders',
  快照核销: 'Snapshots',
  数据统计: 'Analytics',
  安全中心: 'Security',
  系统设置: 'System Settings',
  平台设置: 'Platform Settings',
  站点信息: 'Site Info',
  留言反馈: 'Feedback',
  操作日志: 'Audit Logs',
  修改口令: 'Password',
  账号概览: 'Overview',
  我的服饰: 'My Garments',
  促销核销: 'Promotions',
  设置: 'Settings',
};

export function trNavTitle(zhTitle?: string | null): string {
  const clean = String(zhTitle || '').trim();
  if (!clean || adminLocale.value !== 'en') return clean;
  return TITLE_EN[clean] || clean;
}

/** 英文页面只显示已翻译错误，不直接透传中文服务端消息。 */
export function overseasError(error: unknown): string {
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : '';
  const errors: Record<string, [string, string]> = {
    NETWORK: ['网络异常，请检查连接', 'Network error. Please check your connection.'],
    TIMEOUT: ['请求超时，请重试', 'Request timed out. Please try again.'],
    UNAUTHENTICATED: ['登录已失效，请重新登录', 'Your session expired. Please sign in again.'],
    BAD_REQUEST: ['提交内容不正确，请检查后重试', 'Please check the submitted values and try again.'],
    BOOST_PAYMENT_UNCONFIGURED: ['金额与支付通道待厂家确认后开启', 'Available after the vendor confirms pricing and payment setup.'],
    PROVIDER_NOT_INTEGRATED: ['支付通道待厂家接入', 'Payment provider integration is pending.'],
    PAYMENT_NOT_CONFIGURED: ['支付通道尚未配置', 'Payment has not been configured.'],
    BOOST_GARMENT_INVALID: ['部分服饰已不符合加速条件，请刷新后重选', 'Some garments are no longer eligible. Refresh and select again.'],
    PACKAGE_UNAVAILABLE: ['该套餐暂不可用，请刷新', 'This package is unavailable. Please refresh.'],
    ORDER_NOT_PENDING: ['订单已结束，请刷新订单状态', 'This order is no longer pending. Please refresh its status.'],
    ORDER_NOT_FOUND: ['订单不存在，请刷新', 'Order not found. Please refresh.'],
    UNSUPPORTED_MEDIA: ['图片格式不支持，请使用 JPG、PNG 或 WebP', 'Unsupported image. Please use JPG, PNG or WebP.'],
    EDITION_FEATURE_DISABLED: ['当前版本未开放此功能', 'This feature is not available in this edition.'],
  };
  if (errors[code]) return at(...errors[code]);
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (message && (adminLocale.value === 'zh' || !/[\u3400-\u9fff]/.test(message))) return message;
  return at('操作失败，请刷新后重试', 'Request failed. Please refresh and try again.') + (code ? ` (${code})` : '');
}

const CJK = /[\u3400-\u9fff]/;

/** 报错文字：中文界面照常显示服务端消息；英文界面只显示不含中文的消息，否则显示英文兜底 */
export function errText(error: unknown, zh: string, en: string): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (adminLocale.value !== 'en') return message || zh;
  return message && !CJK.test(message) ? message : en;
}

/** 服务端给的中文短语（如批量操作的跳过原因）：英文界面下返回空串，由调用方省略 */
export function zhOnly(text: string): string {
  return adminLocale.value === 'en' && CJK.test(text) ? '' : text;
}

const dateLocale = () => (adminLocale.value === 'en' ? 'en-US' : 'zh-CN');
export const fmtDateTime = (ms: number): string => new Date(ms).toLocaleString(dateLocale());
export const fmtClock = (ms: number): string =>
  new Date(ms).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' });

/** 代码里弹出的确认框不跟随 el-config-provider 的语言，按钮文字要自己给 */
export const confirmButtons = () => ({ confirmButtonText: at('确定', 'OK'), cancelButtonText: at('取消', 'Cancel') });

/** 「我的服饰」左侧分类（与 merchandisingApi.ts 的 COLLECTIONS 对应） */
const COLLECTION_TEXT: Record<string, [string, string]> = {
  male: ['男装', 'Men'], female: ['女装', 'Women'], kid: ['童装', 'Kids'],
  suit: ['套装', 'Sets'], hot: ['热门', 'Trending'], other: ['其他', 'Other'],
};
export function trCollection(key: string): string {
  const t = COLLECTION_TEXT[key];
  return t ? at(...t) : key;
}

/** 服务端字典里的性别、类型（server/src/lib/garments.js 的 GENDERS / SET_TYPES） */
const DICT_EN: Record<'gender' | 'setType', Record<string, string>> = {
  gender: { female: 'Women', male: 'Men', kid: 'Kids' },
  setType: { suit: 'Seasonal Set', single: 'Single Top' },
};
export function trDict(kind: 'gender' | 'setType', key: string | number, zh: string): string {
  return adminLocale.value === 'en' ? DICT_EN[kind][String(key)] || zh : zh;
}
