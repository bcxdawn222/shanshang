import {
  defaultUnitForLocale,
  isLocale,
  isUnitSystem,
  type LocaleCode,
  type UnitSystem,
} from '../../../packages/shared/src/units.ts';

let deviceDefaultLocale: LocaleCode = 'zh';
let deviceDefaultUnit: UnitSystem = 'metric';
let activeLocale: LocaleCode = 'zh';
let activeUnit: UnitSystem = 'metric';
let userOverrode = false;

function syncDocumentLang() {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = activeLocale === 'en' ? 'en' : 'zh-CN';
  }
}

function emitLocaleChange() {
  syncDocumentLang();
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('shanshang:locale-change', {
      detail: { locale: activeLocale, unit: activeUnit },
    }));
  }
}

export function getLocale(): LocaleCode {
  return activeLocale;
}

export function isEn(): boolean {
  return activeLocale === 'en';
}

export function getUnitSystem(): UnitSystem {
  return activeUnit;
}

export function setLocale(
  next: LocaleCode,
  options: { syncUnit?: boolean; fromUser?: boolean } = {},
): boolean {
  if (!isLocale(next)) return false;
  const { syncUnit = true, fromUser = true } = options;
  const nextUnit = syncUnit ? defaultUnitForLocale(next) : activeUnit;
  if (fromUser) userOverrode = true;
  if (next === activeLocale && nextUnit === activeUnit) return false;
  activeLocale = next;
  activeUnit = nextUnit;
  emitLocaleChange();
  return true;
}

export function toggleLocale(): LocaleCode {
  const next: LocaleCode = activeLocale === 'en' ? 'zh' : 'en';
  setLocale(next, { syncUnit: true, fromUser: true });
  return next;
}

export function setUnitSystem(
  next: UnitSystem,
  options: { fromUser?: boolean } = {},
): boolean {
  if (!isUnitSystem(next)) return false;
  if (options.fromUser !== false) userOverrode = true;
  if (next === activeUnit) return false;
  activeUnit = next;
  emitLocaleChange();
  return true;
}

export function applyDeviceDefaultLocale(
  defaultLocale: unknown,
  defaultUnit: unknown,
  options: { force?: boolean } = {},
): boolean {
  const nextLoc: LocaleCode = isLocale(defaultLocale) ? defaultLocale : 'zh';
  const nextUnit: UnitSystem = isUnitSystem(defaultUnit) ? defaultUnit : defaultUnitForLocale(nextLoc);
  deviceDefaultLocale = nextLoc;
  deviceDefaultUnit = nextUnit;
  if (options.force) userOverrode = false;
  if (userOverrode) return false;
  if (activeLocale === nextLoc && activeUnit === nextUnit) {
    syncDocumentLang();
    return false;
  }
  activeLocale = nextLoc;
  activeUnit = nextUnit;
  emitLocaleChange();
  return true;
}

export function resetToDeviceDefaultLocale(): boolean {
  return applyDeviceDefaultLocale(deviceDefaultLocale, deviceDefaultUnit, { force: true });
}

export function L(zh: string, en: string): string {
  return activeLocale === 'en' ? en : zh;
}

const CATEGORY_EN: Record<string, string> = {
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
  套装: 'Set',
  上装: 'Top',
  下装: 'Bottom',
};

export function trCategory(name?: string | null): string {
  const clean = String(name || '').trim();
  if (!clean || activeLocale !== 'en') return clean;
  return CATEGORY_EN[clean] || clean;
}

const ZODIAC_ZH: Record<string, string> = {
  capricorn: '摩羯座',
  aquarius: '水瓶座',
  pisces: '双鱼座',
  aries: '白羊座',
  taurus: '金牛座',
  gemini: '双子座',
  cancer: '巨蟹座',
  leo: '狮子座',
  virgo: '处女座',
  libra: '天秤座',
  scorpio: '天蝎座',
  sagittarius: '射手座',
};

const ZODIAC_EN: Record<string, string> = {
  capricorn: 'Capricorn', 摩羯座: 'Capricorn',
  aquarius: 'Aquarius', 水瓶座: 'Aquarius',
  pisces: 'Pisces', 双鱼座: 'Pisces',
  aries: 'Aries', 白羊座: 'Aries',
  taurus: 'Taurus', 金牛座: 'Taurus',
  gemini: 'Gemini', 双子座: 'Gemini',
  cancer: 'Cancer', 巨蟹座: 'Cancer',
  leo: 'Leo', 狮子座: 'Leo',
  virgo: 'Virgo', 处女座: 'Virgo',
  libra: 'Libra', 天秤座: 'Libra',
  scorpio: 'Scorpio', 天蝎座: 'Scorpio',
  sagittarius: 'Sagittarius', 射手座: 'Sagittarius',
};

export function trZodiac(keyOrName: string): string {
  if (activeLocale !== 'en') return ZODIAC_ZH[keyOrName] || keyOrName;
  return ZODIAC_EN[keyOrName] || keyOrName;
}

const COLOR_EN: Record<string, string> = {
  红色: 'Red', 橙色: 'Orange', 黄色: 'Yellow', 黑色: 'Black',
  白色: 'White', 绿色: 'Green', 蓝色: 'Blue', 紫色: 'Purple',
  粉色: 'Pink', 米色: 'Beige', 棕色: 'Brown', 灰色: 'Gray',
  热情红: 'Crimson Red', 暖杏橙: 'Warm Apricot', 柔金黄: 'Soft Gold',
  经典黑: 'Classic Black', 月光白: 'Moonlight White', 薄荷绿: 'Mint Green',
  雾蓝: 'Misty Blue', 鸢尾紫: 'Iris Purple', 樱花粉: 'Blossom Pink',
  奶油米: 'Cream Beige', 摩卡棕: 'Mocha Brown', 银灰: 'Silver Gray',
};

export function trColor(name: string): string {
  if (activeLocale !== 'en') return name;
  return COLOR_EN[name] || name;
}

const CHAR_CAT_EN: Record<string, string> = {
  cartoon: 'Cartoon',
  anime: 'Anime',
  future: 'Sci-Fi',
  game: 'Gaming',
  martial: 'Wuxia',
  funny: 'Fun',
};

export function trCharCategory(value: string, zhLabel: string): string {
  if (activeLocale !== 'en') return zhLabel;
  return CHAR_CAT_EN[value] || zhLabel;
}

const RECOMMEND_EN: Record<string, string> = {
  日常通勤: 'Daily Commute',
  通勤上班: 'Work & Office',
  周末逛街: 'Weekend Outing',
  约会聚会: 'Date & Party',
  约会: 'Date Night',
  商务正式: 'Business Formal',
  宴会派对: 'Banquet & Gala',
  度假旅行: 'Vacation & Travel',
  运动休闲: 'Athleisure',
  居家舒适: 'Relaxed Casual',
  简约干练: 'Clean & Sharp',
  温柔优雅: 'Soft & Elegant',
  潮流街头: 'Street Style',
  显瘦气质: 'Tailored & Sleek',
  青春活力: 'Fresh & Vibrant',
  高级质感: 'Elevated Minimal',
  舒适随性: 'Easy & Relaxed',
  气场全开: 'Bold & Confident',
  不限: 'Any',
};

export function trRecommendOption(label: string): string {
  if (activeLocale !== 'en') return label;
  return RECOMMEND_EN[label] || label;
}

const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatMonth(month: number): string {
  if (activeLocale === 'en') return MONTHS_EN[month - 1] || String(month);
  return `${month} 月`;
}

export function formatMonthDay(month: number, day: number): string {
  if (activeLocale === 'en') return `${MONTHS_EN[month - 1] || month} ${day}`;
  return `${month} 月 ${day} 日`;
}
