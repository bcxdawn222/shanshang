import { errorMessage, request } from '../api.js';
import { button, h, toast } from '../dom.js';
import { bindTap } from '../tap.js';
import { trackEvent } from '../events.js';
import { glassModal } from '../glass.js';
import { L } from '../i18n.ts';

/**
 * 试穿结束时暂存一帧换装画面。顾客确认领券后才上传。
 *   → POST /api/device/snapshots 预约短码 → Canvas 合成（画面 + 店铺/品牌、商品名、短码、折扣）
 *   → PUT /api/device/snapshots/:id/image 上传 JPEG → 显示二维码层，30 秒自动关闭。
 * 截取当前显示的上游生成视频，不做本地头部拼接。
 */
const QR_SECONDS = 30;
const MAX_EDGE = 1600; // 合成图长边上限
const BAR_RATIO = 0.3; // 底部信息条高度 / 图宽
const MAX_BYTES = 5 * 1024 * 1024;
const JPEG_QUALITIES = [0.85, 0.7, 0.55];
const FONT = "-apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif";

class SnapError extends Error {}

/**
 * 截取完整远端画面；屏幕 cover 适配可能裁边，保存照片仍保留完整原始输出。
 * SDK（火山 RTC）把远端流渲染成 remote 容器里的 <video>（srcObject 为 MediaStream，一般不受跨域污染）；
 * 兼容将来改成 <canvas> 渲染。若画面被污染，getImageData 会抛 SecurityError，这里提前探测。
 */
function captureFrame(remote) {
  const source = remote.querySelector('video') || remote.querySelector('canvas');
  const isVideo = source instanceof HTMLVideoElement;
  const sw = isVideo ? source.videoWidth : source?.width;
  const sh = isVideo ? source.videoHeight : source?.height;
  if (!source || !sw || !sh || (isVideo && source.readyState < 2)) {
    throw new SnapError('画面还没准备好，请稍候再试');
  }
  // 合成后长边（含信息条）不超过 MAX_EDGE
  const scale = Math.min(1, MAX_EDGE / Math.max(sw, sh + sw * BAR_RATIO));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(sw * scale));
  canvas.height = Math.max(1, Math.floor(sh * scale));
  const ctx = canvas.getContext('2d');
  try {
    ctx.drawImage(source, 0, 0, sw, sh, 0, 0, canvas.width, canvas.height);
    ctx.getImageData(0, 0, 1, 1); // 受污染时抛 SecurityError
  } catch (error) {
    console.error('[snapshot] 截帧失败', error);
    throw new SnapError('截图失败，请重试');
  }
  return canvas;
}

/** 超出宽度时截断加省略号 */
function fitText(ctx, text, maxWidth) {
  const s = String(text || '');
  if (ctx.measureText(s).width <= maxWidth) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${s.slice(0, mid)}…`).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return `${s.slice(0, lo)}…`;
}

/** 画面 + 底部信息条（店铺名/品牌、商品名、折扣文字、核销短码） */
function compose(frame, garment, code) {
  const width = frame.width;
  const barH = Math.round(width * BAR_RATIO);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = frame.height + barH;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(frame, 0, 0);

  const u = width / 100;
  const top = frame.height;
  ctx.fillStyle = '#0b0b16';
  ctx.fillRect(0, top, width, barH);
  const accent = ctx.createLinearGradient(0, 0, width, 0);
  accent.addColorStop(0, '#ff4fd8');
  accent.addColorStop(1, '#6c8cff');
  ctx.fillStyle = accent;
  ctx.fillRect(0, top, width, Math.max(2, Math.round(0.6 * u)));

  const left = 5 * u;
  const leftMax = 56 * u;
  const right = width - 5 * u;
  ctx.textBaseline = 'alphabetic';

  // 左栏：品牌 · 店铺位置 / 商品名 / 折扣 / 有效期提示
  const shop = [garment.brandName, garment.shopLocation].filter(Boolean).join(' · ');
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${4.4 * u}px ${FONT}`;
  ctx.fillText(fitText(ctx, shop || '—', leftMax), left, top + 9 * u);
  ctx.fillStyle = '#dfe3f0';
  ctx.font = `400 ${3.6 * u}px ${FONT}`;
  ctx.fillText(fitText(ctx, garment.title, leftMax), left, top + 15 * u);
  if (garment.discountText) {
    ctx.fillStyle = '#ffb3c6';
    ctx.fillText(fitText(ctx, garment.discountText, leftMax), left, top + 21 * u);
  }
  ctx.fillStyle = '#a3a7b8';
  ctx.font = `400 ${2.8 * u}px ${FONT}`;
  ctx.fillText('7 天内到店出示核销码', left, top + 26.5 * u);

  // 右栏：核销短码
  ctx.textAlign = 'right';
  ctx.fillStyle = '#a3a7b8';
  ctx.font = `400 ${2.8 * u}px ${FONT}`;
  ctx.fillText('核销码', right, top + 11 * u);
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${7.5 * u}px ${FONT}`;
  ctx.fillText(fitText(ctx, code, 36 * u), right, top + 21 * u);
  return canvas;
}

function toJpeg(canvas, quality) {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('toBlob 返回空'))), 'image/jpeg', quality);
    } catch (error) {
      reject(error); // 画布受污染时同步抛 SecurityError
    }
  });
}

async function encode(canvas) {
  try {
    for (const q of JPEG_QUALITIES) {
      const blob = await toJpeg(canvas, q);
      if (blob.size <= MAX_BYTES) return blob;
    }
  } catch (error) {
    console.error('[snapshot] 导出图片失败', error);
    throw new SnapError('截图失败，请重试');
  }
  throw new SnapError('照片过大，请重试');
}

function reserveMessage(status, data) {
  if (status === 404) return '该服饰已下架，暂不能领取优惠';
  if (status === 410) return '优惠已失效，请重新领取';
  if (status === 429) return errorMessage(data, '操作太频繁，请稍后再试');
  return errorMessage(data, `领取失败（${status}），请稍后再试`);
}

function uploadMessage(status, data) {
  if (status === 404) return '本次领取已失效，请重新点击领取';
  if (status === 410) return '本次领取已超时，请重新点击领取';
  if (status === 413) return '照片过大，请重试';
  if (status === 429) return errorMessage(data, '操作太频繁，请稍后再试');
  return errorMessage(data, `照片上传失败（${status}），请稍后再试`);
}

/** 服务端生成的 SVG 走 <img> data URL 显示：放在专用容器里，SVG 内即使有脚本也不会执行 */
function qrImage(svg) {
  const text = String(svg || '').trim();
  if (!/^(<\?xml[\s\S]*?\?>\s*)?<svg[\s>]/i.test(text)) return null;
  return h('img', {
    class: 'snap-qr-img',
    src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`,
    alt: '试穿照片二维码',
    draggable: 'false',
  });
}

export function createSnapshotFlow(remote) {
  let busy = false;
  let disposed = false;
  let qrTimer = null;
  let result = null;
  let controller = null;

  const btn = h('button', { type: 'button', class: 'badge-qr', 'aria-label': L('扫码领优惠', 'Scan for Coupon') }, L('扫码领优惠', 'Scan for Coupon'));

  // 确认层（玻璃弹层；右上角关闭等同取消）
  const confirmModal = glassModal({
    title: L('扫码将保存您的试穿照片', 'Save Your Try-On Photo'),
    class: 'snap-layer',
    onClose: () => closeConfirm(),
    children: [
      h('p', { class: 'snap-tip' }, L('只保存本轮试穿结果，用于领取到店优惠', 'Only this look is saved so you can claim the in-store offer.')),
      h(
        'div',
        { class: 'snap-actions' },
        button(L('取消', 'Cancel'), () => closeConfirm(), 'btn btn-ghost'),
        button(L('确认', 'Confirm'), () => void run(), 'btn btn-primary'),
      ),
    ],
  });
  const confirmLayer = confirmModal.el;

  // 二维码层：二维码本身保持纯白不透明底（.snap-qr），方便扫码
  const qrBox = h('div', { class: 'snap-qr' });
  const qrCode = h('p', { class: 'snap-code' });
  const qrId = h('p', { class: 'snap-id' });
  const qrCount = h('p', { class: 'snap-count' });
  const qrModal = glassModal({
    title: L('微信扫码保存试穿照片', 'Scan QR to Save Photo'),
    class: 'snap-layer',
    onClose: () => closeQr(),
    children: [
      qrBox,
      h('p', { class: 'snap-tip' }, L('核销码', 'Coupon Code')),
      qrCode,
      qrId,
      h('p', { class: 'snap-tip' }, L('7 天内到店出示核销', 'Show in store within 7 days')),
      h('div', { class: 'snap-actions' }, button(L('关闭', 'Close'), () => closeQr(), 'btn btn-ghost')),
      qrCount,
    ],
  });
  const qrLayer = qrModal.el;

  function sync() {
    btn.disabled = disposed || busy || !result;
    btn.textContent = busy ? L('生成中…', 'Generating…') : L('扫码领优惠', 'Scan for Coupon');
  }

  function setBusy(next) {
    busy = next;
    sync();
  }

  function closeConfirm() {
    confirmModal.close();
    setBusy(false);
  }

  function closeQr() {
    clearInterval(qrTimer);
    qrTimer = null;
    qrModal.close();
    qrBox.replaceChildren();
  }

  function showQr({ img, code, id }) {
    closeQr();
    qrBox.replaceChildren(img);
    qrCode.textContent = code;
    qrId.textContent = L(`编号 #${id}`, `Ref #${id}`);
    let left = QR_SECONDS;
    qrCount.textContent = L(`${left} 秒后自动关闭`, `Closes in ${left}s`);
    qrModal.open();
    qrTimer = setInterval(() => {
      left -= 1;
      if (left > 0) qrCount.textContent = L(`${left} 秒后自动关闭`, `Closes in ${left}s`);
      else closeQr();
    }, 1000);
  }

  bindTap(btn, () => {
    if (busy || disposed || !result) return;
    if (result.coupon) {
      showQr(result.coupon);
      return;
    }
    openConfirmation();
  });

  function openConfirmation() {
    if (busy || disposed || !result || confirmModal.isOpen() || qrModal.isOpen()) return false;
    setBusy(true); // 确认层打开期间也算占用，防止连点
    confirmModal.open();
    return true;
  }

  async function run() {
    if (disposed || !confirmModal.isOpen() || !result) return;
    const completed = result;
    const { garment, frame } = completed;
    confirmModal.close();
    controller?.abort();
    const myController = new AbortController();
    controller = myController;
    try {
      const { status, data } = await request('device/snapshots', {
        method: 'POST', body: { garmentId: garment.id }, signal: myController.signal,
      });
      if (completed !== result || myController.signal.aborted) return;
      if (status !== 200 && status !== 201) throw new SnapError(reserveMessage(status, data));
      if (!data?.id || !data?.code) throw new SnapError('领取失败，请稍后再试');
      trackEvent('snapshot_create', { snapshotId: data.id, garmentId: garment.id });
      const img = qrImage(data.qrSvg);
      if (!img) throw new SnapError('二维码生成失败，请稍后再试');

      const blob = await encode(compose(frame, garment, String(data.code)));
      if (completed !== result || myController.signal.aborted) return;
      const form = new FormData();
      form.append('image', blob, 'snapshot.jpg');
      const up = await request(`device/snapshots/${encodeURIComponent(data.id)}/image`, {
        method: 'PUT', form, signal: myController.signal,
      });
      if (completed !== result || myController.signal.aborted) return;
      if (up.status < 200 || up.status >= 300) throw new SnapError(uploadMessage(up.status, up.data));
      completed.coupon = { img, code: String(data.code), id: data.id };
      showQr(completed.coupon);
    } catch (error) {
      if (completed !== result || myController.signal.aborted || error?.name === 'AbortError') return;
      if (error instanceof SnapError) toast(error.message);
      else {
        console.error('[snapshot]', error);
        toast(error instanceof TypeError ? '网络异常，请稍后再试' : '领取失败，请稍后再试');
      }
    } finally {
      if (controller === myController) controller = null;
      if (completed === result) setBusy(false);
    }
  }

  function reset() {
    controller?.abort();
    controller = null;
    result = null;
    closeConfirm();
    closeQr();
  }

  function complete(garment) {
    if (disposed || !garment) return;
    try {
      result = { garment, frame: captureFrame(remote), coupon: null };
    } catch (error) {
      console.warn('[snapshot] 无法保存本轮试穿画面', error);
    }
    sync();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    reset();
  }

  sync();
  return {
    button: btn,
    layers: [confirmLayer, qrLayer],
    canSnapshot: () => !disposed && Boolean(result),
    isBusy: () => !disposed && (busy || confirmModal.isOpen() || qrModal.isOpen()),
    openConfirmation,
    reset,
    complete,
    dispose,
  };
}
