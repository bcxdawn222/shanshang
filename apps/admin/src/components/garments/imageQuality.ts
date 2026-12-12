import { at } from '../../i18n.ts';
// 上传前的图片质量检查：只提醒、不拦截（不知道渲染服务的最低要求，硬拦可能误伤能用的图）。
// 商家批量上传与总后台代传共用。
import { ElMessageBox } from 'element-plus';
import { h } from 'vue';

export interface ImageSize { width: number; height: number }
export interface QualityEntry { label: string; file: Blob }

/** 短边低于这个像素，试穿时衣服容易糊 */
export const MIN_SHORT_SIDE = 800;
/** 宽比高大出这个比例算横图：衣服在画面里偏小 */
const LANDSCAPE_RATIO = 1.15;
/** 显示在上传入口旁的拍图要求 */
export const photoTips = () => at(`竖拍；正面平铺或模特上身；背景干净；衣服占画面八成以上；短边不少于 ${MIN_SHORT_SIDE} 像素`,
  `portrait orientation; garment laid flat or worn by a model; clean background; garment fills at least 80% of the frame; short side at least ${MIN_SHORT_SIDE} px`);
const MAX_LINES = 6;

export async function readImageSize(file: Blob): Promise<ImageSize | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      const size = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      return size;
    } catch { /* 部分浏览器不支持某些格式，退回 <img> */ }
  }
  return new Promise(resolve => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    const done = (size: ImageSize | null) => { URL.revokeObjectURL(url); resolve(size); };
    img.onload = () => done(img.naturalWidth && img.naturalHeight ? { width: img.naturalWidth, height: img.naturalHeight } : null);
    img.onerror = () => done(null);
    img.src = url;
  });
}

export function qualityIssues(size: ImageSize | null): string[] {
  if (!size) return [at('读不出图片尺寸，文件可能已损坏', 'Could not read the image size; the file may be damaged')];
  const { width, height } = size;
  const issues: string[] = [];
  if (Math.min(width, height) < MIN_SHORT_SIDE) {
    issues.push(at(`图片偏小（${width}×${height}），试穿时衣服会糊，建议短边不少于 ${MIN_SHORT_SIDE} 像素`,
      `Image is small (${width}×${height}); the garment will look blurry in try-on. Use a short side of at least ${MIN_SHORT_SIDE} px`));
  }
  if (width > height * LANDSCAPE_RATIO) issues.push(at(`横图（${width}×${height}），衣服在画面里偏小，建议竖拍、让衣服占满画面`,
    `Landscape image (${width}×${height}); the garment looks small. Shoot in portrait and fill the frame`));
  return issues;
}

/** 检查一批图片；有问题时弹框列出，返回是否继续上传（没有问题直接返回 true） */
export async function confirmImageQuality(entries: QualityEntry[]): Promise<boolean> {
  const checked = await Promise.all(entries.map(async e => ({ label: e.label, issues: qualityIssues(await readImageSize(e.file)) })));
  const flagged = checked.filter(c => c.issues.length);
  if (!flagged.length) return true;
  const lines = flagged.slice(0, MAX_LINES).map(c => h('p', { class: 'quality-line' }, at(`${c.label}：${c.issues.join('；')}`, `${c.label}: ${c.issues.join('; ')}`)));
  if (flagged.length > MAX_LINES) lines.push(h('p', at(`……另有 ${flagged.length - MAX_LINES} 张也有问题`, `…and ${flagged.length - MAX_LINES} more with issues`)));
  lines.push(h('p', { class: 'quality-tip' }, at(`拍图要求：${photoTips()}。`, `Photo tips: ${photoTips()}.`)));
  return ElMessageBox.confirm(h('div', lines), at(`${flagged.length} 张图片可能影响试穿效果`, `${flagged.length} image(s) may hurt try-on quality`), {
    type: 'warning', confirmButtonText: at('仍然上传', 'Upload Anyway'), cancelButtonText: at('换图', 'Change Images'), distinguishCancelAndClose: true,
  }).then(() => true, () => false);
}
