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
export const PHOTO_TIPS = `竖拍；正面平铺或模特上身；背景干净；衣服占画面八成以上；短边不少于 ${MIN_SHORT_SIDE} 像素`;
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
  if (!size) return ['读不出图片尺寸，文件可能已损坏'];
  const { width, height } = size;
  const issues: string[] = [];
  if (Math.min(width, height) < MIN_SHORT_SIDE) {
    issues.push(`图片偏小（${width}×${height}），试穿时衣服会糊，建议短边不少于 ${MIN_SHORT_SIDE} 像素`);
  }
  if (width > height * LANDSCAPE_RATIO) issues.push(`横图（${width}×${height}），衣服在画面里偏小，建议竖拍、让衣服占满画面`);
  return issues;
}

/** 检查一批图片；有问题时弹框列出，返回是否继续上传（没有问题直接返回 true） */
export async function confirmImageQuality(entries: QualityEntry[]): Promise<boolean> {
  const checked = await Promise.all(entries.map(async e => ({ label: e.label, issues: qualityIssues(await readImageSize(e.file)) })));
  const flagged = checked.filter(c => c.issues.length);
  if (!flagged.length) return true;
  const lines = flagged.slice(0, MAX_LINES).map(c => h('p', { class: 'quality-line' }, `${c.label}：${c.issues.join('；')}`));
  if (flagged.length > MAX_LINES) lines.push(h('p', `……另有 ${flagged.length - MAX_LINES} 张也有问题`));
  lines.push(h('p', { class: 'quality-tip' }, `拍图要求：${PHOTO_TIPS}。`));
  return ElMessageBox.confirm(h('div', lines), `${flagged.length} 张图片可能影响试穿效果`, {
    type: 'warning', confirmButtonText: '仍然上传', cancelButtonText: '换图', distinguishCancelAndClose: true,
  }).then(() => true, () => false);
}
