import { Readable } from 'node:stream';
import { HttpError } from './http.js';
import { detectImage, detectVideo } from './images.js';

const DISK_RESERVE_BYTES = 1024n ** 3n;
const bad = (message) => new HttpError(400, 'BAD_REQUEST', message);

/** 丢弃不需要的文件分段 */
async function drain(stream) {
  // eslint-disable-next-line no-unused-vars
  for await (const _ of stream) {
    // 消费剩余分片避免连接挂起
  }
}

/**
 * 流式保存图片或视频广告素材：先读前 12 字节文件头识别类型，再边读边写存储，
 * 超出对应类型上限时立即中止并清理半截文件。
 */
export async function saveMediaUpload(part, storage, limits, { emptyMessage = '请选择素材文件', unsupportedMessage } = {}) {
  const it = part.file.iterator({ destroyOnReturn: false });
  let head = Buffer.alloc(0);
  let ended = false;
  while (head.length < 12) {
    const r = await it.next();
    if (r.done) {
      ended = true;
      break;
    }
    head = Buffer.concat([head, Buffer.isBuffer(r.value) ? r.value : Buffer.from(r.value)]);
  }
  if (!head.length) throw bad(emptyMessage);
  let type = null;
  let media = detectImage(head);
  if (media) type = 'image';
  else if ((media = detectVideo(head))) type = 'video';
  if (!type || !media) {
    await it.return();
    part.file.resume();
    throw new HttpError(400, 'UNSUPPORTED_MEDIA', unsupportedMessage ?? '只支持 MP4、WebM 视频和 JPG、PNG、WebP 图片');
  }
  const max = limits[type];
  const tooLarge = () =>
    new HttpError(413, 'FILE_TOO_LARGE', type === 'video' ? '视频文件过大' : '图片不能超过 10MB');
  if (head.length > max) {
    await it.return();
    part.file.resume();
    throw tooLarge();
  }
  if (await storage.availableBytes() <= BigInt(max) + DISK_RESERVE_BYTES) {
    await it.return();
    part.file.resume();
    throw new HttpError(507, 'AD_STORAGE_LOW', '磁盘空间不足，无法上传广告素材 / Insufficient disk space to upload ad media');
  }
  let size = head.length;
  async function* body() {
    try {
      yield head;
      while (!ended) {
        const r = await it.next();
        if (r.done) break;
        const chunk = Buffer.isBuffer(r.value) ? r.value : Buffer.from(r.value);
        size += chunk.length;
        if (size > max) throw tooLarge();
        yield chunk;
      }
      if (part.file.truncated) throw tooLarge();
    } finally {
      await it.return();
      part.file.resume();
    }
  }
  const key = await storage.putStream('ads', Readable.from(body()), media.ext);
  return { key, type, size, filename: part.filename || '' };
}

/** 读取包含文本字段与单个 `file` 文件的 multipart 上传 */
export async function readMediaUpload(request, storage, limits, options = {}) {
  if (!request.isMultipart()) throw bad('请用表单上传');
  const fields = {};
  let saved = null;
  try {
    for await (const part of request.parts({ limits: { fileSize: Math.max(limits.image, limits.video) + 1 } })) {
      if (part.type !== 'file') {
        if (typeof part.value === 'string') fields[part.fieldname] = part.value;
        continue;
      }
      if (part.fieldname !== 'file' || saved) {
        await drain(part.file);
        continue;
      }
      saved = await saveMediaUpload(part, storage, limits, options);
    }
  } catch (error) {
    if (saved) await storage.remove(saved.key).catch(() => {});
    throw error;
  }
  return { fields, saved };
}
