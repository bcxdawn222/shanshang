import { randomInt } from 'node:crypto';
import { writeAudit } from './audit.js';
import { effectiveUiMode, overseasSettings } from './edition.ts';
import { loadDicts, parseGarmentFields, tryXmaxUpload } from './garments.js';
import { HttpError } from './http.js';
import { detectImage } from './images.js';
import { domesticTrainWindow } from './trainWindow.js';
import { uploadImage } from './xmax.js';
import { catalogInput, uploadPlacement } from '../merchandising/catalog.ts';

/** 服饰上传：商家后台和总后台（替商家上传）共用同一套校验、格位、训练等待和自动上架 */
export async function readUpload(request, allowReference = false) {
  if (!request.isMultipart()) throw new HttpError(400, 'BAD_REQUEST', '请用表单上传');
  const fields = {};
  let file = null;
  let reference = null;
  let invalidFileField = false;
  for await (const part of request.parts(allowReference ? { limits: { files: 2 } } : {})) {
    if (part.type === 'file') {
      const buf = await part.toBuffer();
      if (part.fieldname === 'image' && file === null) file = buf;
      else if (allowReference && part.fieldname === 'tryonReference' && reference === null) reference = buf;
      else invalidFileField = true;
    } else if (typeof part.value === 'string') {
      fields[part.fieldname] = part.value;
    }
  }
  if (invalidFileField) throw new HttpError(400, 'BAD_REQUEST', '上传的图片字段不正确或重复');
  return { fields, file, reference };
}

/** 试穿参考图：存本地并转存上游；上游失败时删掉本地文件 */
export async function prepareReference(ctx, file, image) {
  const key = await ctx.storage.put('garments', file, image.ext);
  try {
    const xmaxUrl = await uploadImage(ctx, file, image.mime);
    return { key, xmaxUrl };
  } catch (error) {
    await ctx.storage.remove(key);
    throw error;
  }
}

/**
 * 新建一件服饰，返回 id。upload 为 readUpload(request, true) 的结果；
 * 操作日志的操作人取登录账号（总后台替商家上传时是管理员），auditDetail 附加到日志详情
 */
export async function createGarment(ctx, request, merchantId, upload, auditDetail = {}) {
  const { db, now, storage } = ctx;
  const { fields, file: display, reference: suppliedReference } = upload;
  const file = display ?? suppliedReference;
  const reference = display ? suppliedReference : null;
  if (!file?.length) throw new HttpError(400, 'BAD_REQUEST', '请选择服饰图片');
  const image = detectImage(file);
  if (!image) throw new HttpError(400, 'UNSUPPORTED_MEDIA', '只支持 JPG、PNG、WebP 图片');
  const referenceImage = reference === null ? null : detectImage(reference);
  if (reference !== null && !referenceImage) {
    throw new HttpError(400, 'UNSUPPORTED_MEDIA', '试穿参考图只支持 JPG、PNG、WebP 图片');
  }
  const input = parseGarmentFields(loadDicts(db), fields);
  const catalog = catalogInput(fields, now());
  const overflow = fields.overflowToWarehouse === 'true';
  uploadPlacement(db, merchantId, catalog, overflow);

  const imageKey = await storage.put('garments', file, image.ext);
  let prepared;
  try {
    if (referenceImage) prepared = await prepareReference(ctx, reference, referenceImage);
    const xmaxUrl = prepared ? prepared.xmaxUrl : await tryXmaxUpload(ctx, file, image.mime, request.log);
    const t = now();
    const overseas = effectiveUiMode(db, ctx.config, merchantId) === 'overseas';
    const settings = overseasSettings(db, ctx.config);
    // 国内：商家覆盖 → 平台默认（可在平台设置改）；海外沿用 overseas_train_*
    const domestic = overseas ? null : domesticTrainWindow(db, merchantId, t);
    const availableAt = t + randomInt(overseas ? settings.overseasTrainMinMinutes * 60000 : domestic.minMs,
      (overseas ? settings.overseasTrainMaxMinutes * 60000 : domestic.maxMs) + 1);
    const confirmMode = overseas ? settings.garmentConfirmMode : 'auto';
    return db.transaction(() => {
      // 并发上传时再查一次格位
      const placement = uploadPlacement(db, merchantId, catalog, overflow);
      const r = db
        .prepare(
          `INSERT INTO garment (merchant_id, title, gender, set_type, category_id, color_id, scene_ids, discount_text,
                                shop_location, image_key, tryon_reference_key, xmax_url, status, available_at, created_at, updated_at,
                                collection_key, placement, publish_at, schedule_state,
                                suit_price_fen, top_price_fen, bottom_price_fen, confirm_mode, train_mode)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reviewing', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'standard')`,
        )
        .run(
          merchantId,
          input.title,
          input.gender,
          input.setType,
          input.categoryId,
          input.colorId,
          JSON.stringify(input.sceneIds),
          input.discountText,
          input.shopLocation,
          imageKey,
          prepared?.key ?? null,
          xmaxUrl,
          availableAt,
          t,
          t,
          catalog.collection, placement, catalog.publishAt, catalog.publishAt ? 'pending' : 'none',
          input.suitPriceFen, input.topPriceFen, input.bottomPriceFen, confirmMode,
        );
      const newId = Number(r.lastInsertRowid);
      writeAudit(db, {
        actorId: request.account.id, action: 'garment.upload', targetType: 'garment', targetId: newId,
        detail: { title: input.title, xmax: Boolean(xmaxUrl), ...auditDetail }, ip: request.ip, now: now(),
      });
      return newId;
    })();
  } catch (error) {
    await Promise.all([storage.remove(imageKey), ...(prepared ? [storage.remove(prepared.key)] : [])]);
    throw error;
  }
}
