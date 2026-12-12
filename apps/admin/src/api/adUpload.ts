import { at } from '../i18n';
import { ApiError } from '../api.js';
import { finite, invalid, record } from './contracts';

export function readAdUploadLimits(value: unknown) {
  if (!record(value) || !finite(value.image) || !finite(value.video) ||
      !Number.isSafeInteger(value.image) || !Number.isSafeInteger(value.video) || value.image <= 0 || value.video <= 0) return invalid();
  return { image: value.image, video: value.video };
}

export function formatAdLimit(bytes: number): string {
  if (bytes % 1024 ** 3 === 0) return `${bytes / 1024 ** 3} GiB`;
  if (bytes % 1024 ** 2 === 0) return `${bytes / 1024 ** 2} MiB`;
  return `${bytes.toLocaleString()} B`;
}

export function adFileTooLarge(type: 'image' | 'video', bytes: number): string {
  const size = formatAdLimit(bytes);
  return type === 'image' ? at(`图片不能超过 ${size}`, `Images cannot exceed ${size}`)
    : at(`视频不能超过 ${size}`, `Videos cannot exceed ${size}`);
}

export function adUploadError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'AD_STORAGE_LOW') return at('磁盘空间不足，无法上传广告素材', 'Insufficient disk space to upload ad media');
    if (error.status === 413) return at('上传文件超出大小限制', 'The upload exceeds the size limit');
    if (error.code === 'ABORTED') return at('已取消上传', 'Upload canceled');
    if (error.code === 'TIMEOUT') return at('上传超时，请检查网络后重试', 'Upload timed out. Check your connection and try again.');
    if (error.code === 'NETWORK') return at('网络异常，请检查连接', 'Network error. Check your connection.');
  }
  return error instanceof Error ? error.message : at('上传失败', 'Upload failed');
}
