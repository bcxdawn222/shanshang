import { HttpError } from './http.js';

/** 读取 multipart 里名为 image 的单张图片 */
export async function readImage(request) {
  if (!request.isMultipart()) throw new HttpError(400, 'BAD_REQUEST', '请用表单上传');
  let file = null;
  for await (const part of request.parts()) {
    if (part.type !== 'file') continue;
    const buf = await part.toBuffer();
    if (part.fieldname === 'image' && !file) file = buf;
  }
  return file;
}

/** LIKE 包含匹配的参数：转义 \ % _，配合 ESCAPE '\'；空关键字返回 null */
export const likeParam = (keyword) => {
  const kw = (keyword ?? '').trim();
  return kw ? `%${kw.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
};

/** 毫秒时间戳 → 北京时间 YYYY-MM-DD HH:mm:ss */
export const shanghaiTime = (ms) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
