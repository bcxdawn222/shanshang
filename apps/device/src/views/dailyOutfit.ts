import { ZODIACS } from '@shanshang/shared';
import { isEn, trColor, trZodiac } from '../i18n.ts';

export interface DailyOutfit {
  key: string;
  label: string;
  symbol: string;
  advice: string;
  color: string;
  colorLabel: string;
  hex: string;
  text: string;
}

const SYMBOLS = ['♑', '♒', '♓', '♈', '♉', '♊', '♋', '♌', '♍', '♎', '♏', '♐'];
const NOTES = [
  '踏实落地，静待回响', '迸发灵感，求同存异', '用心体验，落笔为凭',
  '主动出发，利落有型', '守稳节奏，审慎选择', '广接信息，慎许诺言',
  '深耕旧缘，缓交底牌', '适合推介，收敛锋芒', '核查细节，不急落单',
  '善于协调，切忌犹豫', '洞察风险，预留退路', '外出拓客，勿贪多求快',
];
const NOTES_EN = [
  'Steady steps bring lasting results', 'Fresh sparks meet open minds', 'Savor the moment with clarity',
  'Lead boldly with crisp style', 'Stay grounded and choose calmly', 'Stay curious and keep options open',
  'Nurture connections at your own pace', 'Great day to shine with poise', 'Check the details before deciding',
  'Harmonize effortlessly and act decisively', 'Read the room and stay nimble', 'Explore boldly without rushing',
];
const TIPS = [
  '用一处亮色唤醒整套搭配', '把同色系穿出层次', '用干净的线条表达自信',
  '让舒适面料陪你从容出门', '为熟悉的穿搭换一个新配色', '保留一件最喜欢的单品',
  '用简约配饰点亮细节', '让宽松与利落取得平衡', '给日常装扮增加一点仪式感',
  '试试轻盈叠穿与自然比例', '用柔和色彩放慢今天的节奏', '让鞋包与衣服呼应一处颜色',
];
const TIPS_EN = [
  'Wake up your outfit with one vibrant accent', 'Layer tonal shades for effortless depth', 'Let clean tailoring speak with confidence',
  'Choose breathable fabrics for all-day ease', 'Refresh a classic silhouette with a new hue', 'Anchor your look around a favorite hero piece',
  'Elevate simple lines with minimal accessories', 'Balance relaxed drape with crisp structure', 'Add a refined detail to your everyday uniform',
  'Try light layering with natural proportions', 'Slow the pace with soft, calming colors', 'Echo one key shade across shoes and outerwear',
];
const COLORS = [
  ['红色', '热情红', '#b65a55'], ['橙色', '暖杏橙', '#d69c77'],
  ['黄色', '柔金黄', '#ceb775'], ['黑色', '经典黑', '#424957'],
  ['白色', '月光白', '#e8eaee'], ['绿色', '薄荷绿', '#9dbdb5'],
  ['蓝色', '雾蓝', '#aab8cb'], ['紫色', '鸢尾紫', '#b0a2c6'],
  ['粉色', '樱花粉', '#d7b2b9'], ['米色', '奶油米', '#d8cdb7'],
  ['棕色', '摩卡棕', '#a8917d'], ['灰色', '银灰', '#bcc0c7'],
];

/** 当地日期作为种子；相邻日期的配色和文案不同，同一天保持稳定。 */
export function dailyOutfits(date: string): DailyOutfit[] {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!parts) throw new RangeError('穿搭日期格式错误');
  const day = Math.floor(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])) / 86400000);
  const en = isEn();
  return ZODIACS.map((z: { key: string; name: string }, index: number) => {
    const [color, colorLabel, hex] = COLORS[((day + index * 5) % COLORS.length + COLORS.length) % COLORS.length];
    const tipIndex = ((day + index * 7) % TIPS.length + TIPS.length) % TIPS.length;
    const advice = en ? TIPS_EN[tipIndex] : TIPS[tipIndex];
    const note = en ? NOTES_EN[index] : NOTES[index];
    const dispLabel = en ? trZodiac(z.key) : z.name;
    const dispColorLabel = en ? trColor(colorLabel) : colorLabel;
    return {
      key: z.key,
      label: dispLabel,
      symbol: SYMBOLS[index],
      advice: note,
      color,
      colorLabel: dispColorLabel,
      hex,
      text: en
        ? `${note}. ${advice} — try ${dispColorLabel} today.`
        : `${NOTES[index]}。${TIPS[tipIndex]}，今天可以试试${colorLabel}。`,
    };
  });
}
