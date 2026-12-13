import { errorMessage, mediaUrl, request } from '../api.js';
import { button, h, toast } from '../dom.js';
import { createBilling } from '../segments.js';
import { trackEvent } from '../events.js';
import { markGarment, trackGarmentClick, viewKey } from '../impressions.ts';
import { resetIdle } from '../idle.js';
import { createSnapshotFlow } from './snapshot.js';
import { reportDiagnostic, reportPlaybackIssue } from '../diagnosticQueue.ts';
import { observePlayback } from './diagnostics.ts';
import { createTryonLimit } from './tryonLimit.ts';
import { createTryonCamera, tryonStream } from './tryonCamera.ts';
import { createXmaxSession, waitForXmaxCleanup } from './xmaxSession.ts';
import { runtimeFailure } from '../devicePerformance.ts';
import { waitForPreviewPaint } from './videoFrame.ts';
import { X, createElement } from 'lucide';
import { isDegraded } from '../../../../packages/shared/src/antiDevtool.ts';
import { registerTryonControl } from '../voice/controls.ts';

/**
 * 摄像头复制轨道直传；首次生成经SDK首帧预热后显示远端视频。
 * 换衣更新同一任务的条件并保留画面，离开时关闭 SDK 和复制轨道。
 * 首件首帧后计时；换衣在条件更新返回并收到后续视频帧后计新一段。
 * 断线只自动重连 MAX_RECONNECTS 次并退避，避免无人值守时反复建会话烧积分。
 * 原始预览由页面独立持有，启用原脸恢复且关闭额外美颜，不做本地头部拼接。
 */
export const TRYON_MODEL = 'x2.1';
const PRESERVE = '，保持人物身份、脸部轮廓、表情、发型、体型、姿态和背景不变，不美颜、不瘦身';
const BACK_VIEW = '，人物转身时对衣服背面根据参考图进行合理补全，保持同款颜色、材质、版型和衣长一致，前后连续自然，不新增图案、logo、装饰或无依据的结构';
const FACE_RESTORATION = true;
const MAX_RECONNECTS = 2;
const BACKOFF_MS = [3000, 10000];
const URL_CACHE_KEY = 'shanshang.rt-ref.v1';
let keyRetryAt = 0;

function garmentPrompt(garment) {
  if (garment.setType === 'suit' || /连衣裙|连体|套装/.test(garment.category)) {
    return `视频中人物衣服替换成参考图中衣服${PRESERVE}，只改变服装，服装自然贴合原本身形${BACK_VIEW}`;
  }
  const part = /下装|裤子|裤装|半身裙/.test(garment.category) ? '下装' : '上衣';
  return `将参考图的${part}穿到视频人物身上，其他保持不变${PRESERVE}${BACK_VIEW}`;
}

const kiosk = () => window.MagicMirrorKiosk;

// 生成期间和领券弹层/上传期间不进待机；结束后恢复本地预览和普通待机计时。
let tryonActive = false;
let activeSnapshotBusy = () => false;
export const isTryonActive = () => tryonActive || activeSnapshotBusy();

function reportBusy(busy) {
  try {
    kiosk()?.setUpdateInstallIdle?.(!busy);
  } catch {
    /* 浏览器直接打开时没有壳 */
  }
}

export async function streamSettings() {
  const getter = kiosk()?.getTryonSdkSettings;
  if (typeof getter !== 'function') return tryonStream(null);
  let timer;
  try {
    const s = await Promise.race([
      Promise.resolve().then(() => getter.call(kiosk())),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), 2500); }),
    ]);
    if (s?.width && s?.height) {
      return tryonStream(s);
    }
  } catch (error) {
    console.warn('[tryon] 读取壳清晰度设置失败', error);
  } finally {
    clearTimeout(timer);
  }
  return tryonStream(null);
}

class TryonError extends Error {
  constructor(message, { retryable = true } = {}) {
    super(message);
    this.retryable = retryable;
  }
}

export async function fetchTemporaryKey(replaceKeyId) {
  if (Date.now() < keyRetryAt) {
    throw Object.assign(new TryonError('试穿服务暂时繁忙', { retryable: false }), { rateLimited: true });
  }
  const { status, data, headers } = await request('device/rt-token', {
    method: 'POST', body: replaceKeyId ? { reuse: true, replaceKeyId } : { reuse: true },
  });
  const token = typeof data?.token === 'string' && data.token
    ? data.token
    : typeof data?.temporaryApiKey === 'string' && data.temporaryApiKey
      ? data.temporaryApiKey
      : '';
  if (status === 200 && token) {
    return { apiKey: token, keyId: typeof data.keyId === 'string' ? data.keyId : null };
  }
  if (status === 429) {
    const value = headers.get('Retry-After');
    const seconds = value && /^\d+$/.test(value) ? Math.max(1, Number(value)) : 60;
    keyRetryAt = Date.now() + Math.min(seconds, 3600) * 1000;
    throw Object.assign(new TryonError('试穿服务暂时繁忙', { retryable: false }), {
      rateLimited: true, code: 'TOO_MANY_REQUESTS', details: { http_status: status },
    });
  }
  // 503 未配置 / 429 频率限制 / 403 未绑定：重试没有意义
  const retryable = status >= 500 && status !== 503;
  throw Object.assign(new TryonError(errorMessage(data, `获取试穿密钥失败（${status}）`), { retryable }), {
    details: { http_status: status, business_code: data?.error?.code },
  });
}

function readUrlCache() {
  try {
    const v = JSON.parse(localStorage.getItem(URL_CACHE_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/** 参考图：优先用服务端下发的封装引用；为空时由服务端兜底转存，浏览器不直连第三方存储 */
async function ensureRefUrl(_client, garment, signal) {
  if (garment.renderRef) return garment.renderRef;
  const cache = readUrlCache();
  const hit = cache[garment.id];
  const referencePath = garment.tryonReferencePath ?? garment.imagePath;
  if (hit?.path === referencePath && hit.ref) return hit.ref;
  const { status, data } = await request(`device/garments/${garment.id}/prepare-ref`, {
    method: 'POST',
    signal,
  });
  if (status !== 200 || typeof data?.renderRef !== 'string' || !data.renderRef) {
    throw new TryonError(errorMessage(data, '服饰参考图准备失败，请重试'), { retryable: status >= 500 });
  }
  cache[garment.id] = { path: referencePath, ref: data.renderRef };
  try {
    localStorage.setItem(URL_CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* 存不下就下次再向服务端取 */
  }
  return data.renderRef;
}

function friendlyError(error) {
  const message = String(error?.message || error || '');
  if (error?.details?.business_code === 'HOURS_EXHAUSTED' || /时长已用完|HOURS_EXHAUSTED/.test(message)) return '试穿时长已用完，请联系销售充值';
  if (typeof error?.retryable === 'boolean') return message;
  if (error?.code === 'INVALID_API_KEY') return '试穿密钥无效，请管理员核对上游配置';
  if (/permission|notallowed|denied|拒绝/i.test(message)) return '摄像头没有权限，请联系工作人员';
  if (/notfound|devicesnotfound|未找到/i.test(message)) return '没有找到摄像头，请联系工作人员';
  if (/points|credit|积分|余额/i.test(message)) return '试穿服务额度不足，请联系工作人员';
  return message || '试穿启动失败';
}

function isRetryable(error) {
  // 时长用完重连也没用，等商家充值
  if (error?.details?.business_code === 'HOURS_EXHAUSTED' || /时长已用完|HOURS_EXHAUSTED/.test(String(error?.message || error || ''))) return false;
  if (typeof error?.retryable === 'boolean') return error.retryable;
  if (['INVALID_API_KEY', 'INVALID_CONFIGURATION', 'CAMERA_PERMISSION_DENIED',
    'MEDIA_ERROR', 'UNSAFE_IMAGE', 'CANCELLED'].includes(error?.code)) return false;
  if (['NotReadableError', 'TrackStartError', 'AbortError'].includes(error?.name)) return false;
  const message = String(error?.message || error || '');
  // 摄像头、密钥、额度类问题重连也解决不了
  return !/permission|notallowed|denied|拒绝|notfound|未找到|api.?key|unauthorized|401|密钥|points|credit|quota|insufficient|exhausted|expired|过期|积分|余额|额度|Timeout starting video source|Could not start video source/i.test(message);
}

import { getGarmentSessionMatch } from './sizingSession.ts';
import { L } from '../i18n.ts';

/** @param {import('./cameraWarmup.ts').CameraHandoff | null} prepared */
export function tryonEntry(items, garmentId, sourceKey = '', prepared = null, wardrobe, sequence = false) {
  return {
    fullscreen: true,
    render(root, nav) {
      // 埋点与计费同一时机：上屏开始计时报 tryon_start，结算一段报 tryon_end（同一时长）
      const billing = createBilling({
        onStart: ({ garmentId: id }) => trackEvent('tryon_start', { garmentId: id, sourceKey }),
        onEnd: ({ garmentId: id, durationMs }, { keepalive }) =>
          trackEvent('tryon_end', { garmentId: id, durationMs, sourceKey }, { keepalive }),
      });
      let currentId = garmentId;
      let confirmedGarmentId = null;
      let phase = 'connecting'; // connecting | running | switching | reconnecting | failed
      let session = null;
      let disposed = false;
      const lifetime = new AbortController();
      let reconnects = 0;
      let retryTimer = null;
      let attempt = 0;
      let remoteReady = false;
      let closing = null;
      let contextTimer = null;
      let contextConfirmed = false;
      const railKeys = new Map(items.map(g => [g.id, viewKey()]));

      const current = () => items.find((g) => g.id === currentId) || items[0];

      const remote = h('div', { class: 'tryon-remote' });
      const local = prepared ? prepared.local : h('div', { class: 'tryon-local' });
      const camera = prepared ? prepared.camera : createTryonCamera(local);
      let preparation = prepared?.preparation;
      const stage = h('div', { class: 'tryon-stage' }, local, remote);
      const statusText = h('p', { class: 'tryon-status-text' });
      const statusActions = h('div', { class: 'tryon-status-actions' });
      const status = h('div', { class: 'tryon-status' }, statusText, statusActions);
      const badgeLocation = h('p', { class: 'badge-location' });
      const badgeDiscount = h('p', { class: 'badge-discount' });
      const badgeSizing = h('p', { class: 'badge-sizing', hidden: true });
      const snap = createSnapshotFlow(remote);
      const mySnapshotBusy = () => !disposed && snap.isBusy();
      activeSnapshotBusy = mySnapshotBusy;
      const badge = h(
        'aside',
        { class: 'tryon-badge' },
        h('p', { class: 'badge-title' }, L('店铺位置', 'Store Location')),
        badgeLocation,
        badgeDiscount,
        badgeSizing,
        snap.button,
      );
      const rail = h('div', { class: 'tryon-rail', role: 'group', 'aria-label': L('选择试穿服饰', 'Select garment to try on') });
      const title = h('p', { class: 'tryon-wardrobe-title', 'aria-live': 'polite' });
      const clear = button(L('清空列表', 'Clear List'), () => {
        wardrobe.clear();
        items.length = 0;
        currentId = null;
        updateBadge();
        if (phase === 'preview') renderRail();
        else void finishTryon();
      }, 'btn btn-ghost wardrobe-clear');
      const timing = createTryonLimit({
        list: sequence,
        onEnd: () => void finishTryon(true),
        onExpire: () => {
          if (sequence && phase === 'running' && remoteReady) {
            const next = items[items.findIndex(item => item.id === currentId) + 1];
            if (next) {
              void selectGarment(next.id);
              return;
            }
          }
          void finishTryon(true);
        },
        onBack: () => nav.back(),
      });

      root.append(
        h('div', { class: 'tryon' }, stage, status,
          h('aside', { class: 'tryon-sidebar', 'aria-label': '试穿选衣' }, badge, timing.controls,
            title, clear,
            h('div', { class: 'tryon-bar' }, rail)),
          ...snap.layers, ...timing.layers),
      );
      const playback = observePlayback({
        scene: 'tryon', local: camera.video, output: remote,
        resultVisible: () => stage.classList.contains('remote-ready'),
      }, reportPlaybackIssue);

      function setStatus(text, actions = []) {
        statusText.textContent = text;
        statusActions.replaceChildren(...actions);
        status.hidden = false;
      }

      function hideStatus() {
        status.hidden = true;
      }

      function updateBadge() {
        const g = current();
        badgeLocation.textContent = g?.shopLocation || g?.brandName || '—';
        badgeDiscount.textContent = g?.discountText || '';
        badgeDiscount.hidden = !g?.discountText;
        const sizingHint = g ? getGarmentSessionMatch(g.id) : null;
        if (sizingHint) {
          const m = sizingHint.match;
          const prim = m?.displayPrimary || m?.primary;
          const alt = m?.displayAlternate || m?.alternate;
          badgeSizing.textContent = prim
            ? L(
              `推荐尺码：${prim}${alt ? ` / ${alt}` : ''} · ${sizingHint.shapeLabel}`,
              `Rec. Size: ${prim}${alt ? ` / ${alt}` : ''} · ${sizingHint.shapeLabel}`,
            )
            : L(`该款暂无品牌尺码表 · ${sizingHint.shapeLabel}`, `No size chart · ${sizingHint.shapeLabel}`);
          badgeSizing.hidden = false;
        } else {
          badgeSizing.textContent = '';
          badgeSizing.hidden = true;
        }
      }

      function renderRail() {
        title.textContent = L(`闪裳列表 ${items.length} 件`, `Try-On List (${items.length})`);
        clear.disabled = items.length === 0;
        rail.replaceChildren(
          ...items.map((g, index) => {
            const item = button([
              h('img', { src: mediaUrl(g.imagePath), alt: '', draggable: 'false', loading: 'lazy' }),
            ], event => void selectGarment(g.id, event.currentTarget), `tryon-thumb${g.id === currentId && phase !== 'preview' ? ' active' : ''}`);
            item.setAttribute('aria-label', L(`试穿第 ${index + 1} 件服饰`, `Try on item ${index + 1}`));
            item.setAttribute('aria-pressed', String(g.id === currentId && phase !== 'preview'));
            markGarment(item, g.id, sourceKey, railKeys.get(g.id));
            const remove = button(createElement(X, { 'aria-hidden': 'true' }), () => {
              wardrobe.remove(g.id);
              items.splice(items.indexOf(g), 1);
              if (currentId === g.id) {
                currentId = null;
                updateBadge();
                if (phase !== 'preview') {
                  void finishTryon();
                  return;
                }
              }
              renderRail();
            }, 'tryon-remove');
            remove.setAttribute('aria-label', L(`移出第 ${index + 1} 件服饰`, `Remove item ${index + 1}`));
            remove.title = '移出闪裳列表';
            return h('div', { class: 'tryon-rail-item' }, item, remove);
          }),
        );
        const active = rail.querySelector('.active')?.parentElement;
        if (active) {
          const top = active.offsetTop;
          if (top < rail.scrollTop) rail.scrollTop = top;
          else if (top + active.offsetHeight > rail.scrollTop + rail.clientHeight) {
            rail.scrollTop = top + active.offsetHeight - rail.clientHeight;
          }
        }
      }

      function resetStage() {
        clearTimeout(contextTimer);
        contextConfirmed = false;
        confirmedGarmentId = null;
        remoteReady = false;
        stage.classList.remove('remote-ready');
        remote.replaceChildren();
      }

      function present() {
        if (!remoteReady || !session || phase !== 'running' || !contextConfirmed || confirmedGarmentId !== currentId) return;
        if (billing.activeGarmentId !== confirmedGarmentId) billing.open(confirmedGarmentId);
        timing.start();
      }

      function waitForContext() {
        clearTimeout(contextTimer);
        if (contextConfirmed) return;
        contextTimer = setTimeout(() => {
          if (disposed || contextConfirmed) return;
          toast('未收到有效换装画面，已停止生成，请重新试穿');
          void finishTryon();
        }, 15000);
      }

      async function finishTryon(allowCoupon = false) {
        if (phase === 'preview') return;
        if (allowCoupon && remoteReady && phase === 'running' && contextConfirmed && confirmedGarmentId === currentId && billing.activeGarmentId === currentId) {
          snap.complete(current());
        }
        attempt += 1;
        clearTimeout(retryTimer);
        timing.stop();
        billing.close();
        if (preparation) {
          preparation.dispose();
          preparation = null;
        }
        const s = session;
        session = null;
        phase = 'preview';
        playback.phase('preview');
        tryonActive = false;
        resetIdle();
        resetStage();
        renderRail();
        hideStatus();
        if (s) {
          const pendingClose = s.disconnect().catch(error => console.warn('[tryon] 结束试穿断开异常', error));
          closing = pendingClose;
          await pendingClose;
          if (closing === pendingClose) closing = null;
        }
        if (!disposed) reportBusy(false);
      }

      /** 会话丢失：先结算当前件，再决定是否有限次重连 */
      function dropSession() {
        attempt += 1;
        billing.close();
        const s = session;
        session = null;
        if (s) {
          const pendingClose = s.disconnect().catch(error => console.warn('[tryon] 断开异常', error))
            .finally(() => { if (closing === pendingClose) closing = null; });
          closing = pendingClose;
        }
        resetStage();
        reportBusy(false);
      }

      function retryOrFail(error, keyId, replaced) {
        if (disposed) return;
        console.error('[tryon]', error);
        const keyInvalid = [46018, 46019].includes(Number(error?.apiCode));
        if (keyId && !replaced && keyInvalid) {
          phase = 'reconnecting';
          timing.pause();
          void connect(keyId);
          return;
        }
        if (!keyInvalid && isRetryable(error) && reconnects < MAX_RECONNECTS) {
          const delay = BACKOFF_MS[reconnects] ?? BACKOFF_MS[BACKOFF_MS.length - 1];
          reconnects += 1;
          phase = 'reconnecting';
          timing.pause();
          setStatus(`${friendlyError(error)}，${Math.round(delay / 1000)} 秒后重连（${reconnects}/${MAX_RECONNECTS}）…`);
          retryTimer = setTimeout(() => void connect(), delay);
          return;
        }
        phase = 'failed';
        tryonActive = false;
        resetIdle();
        timing.stop();
        playback.phase('preview');
        const cameraUnavailable = error?.code === 'CAMERA_UNAVAILABLE';
        const retry = cameraUnavailable ? button(L('下载设备客户端', 'Download Kiosk Client'), () => {
            location.assign(new URL(`${import.meta.env.BASE_URL}download/`, location.origin).href);
          }, 'btn btn-primary') : button(
            L('重新试穿', 'Try Again'),
            () => {
              reconnects = 0;
              void connect();
            },
            'btn btn-primary',
          );
        const back = button(L('返回', 'Back'), () => nav.back(), 'btn btn-ghost');
        if (error?.rateLimited) {
          phase = 'cooldown';
          const remaining = Math.max(1, Math.ceil((keyRetryAt - Date.now()) / 1000));
          retry.disabled = true;
          setStatus(L(`试穿服务暂时繁忙，请在 ${remaining} 秒后重试`, `Try-on service busy. Retry in ${remaining}s.`), [retry, back]);
          retryTimer = setTimeout(() => {
            phase = 'failed';
            retry.disabled = false;
            statusText.textContent = L('可以重新试穿', 'Ready to try again');
          }, remaining * 1000);
          return;
        }
        setStatus(friendlyError(error), [retry, back]);
      }

      async function connect(replaceKeyId = null) {
        if (disposed) return;
        const connectionAttempt = ++attempt;
        if (closing) await closing;
        if (disposed || connectionAttempt !== attempt) return;
        const garment = current();
        if (!garment) {
          await finishTryon();
          return;
        }
        tryonActive = true;
        phase = 'connecting';
        playback.phase('camera');
        hideStatus();
        timing.prepare();
        let keyId = null;
        try {
          if (isDegraded()) throw new TryonError('连接失败，请稍后重试', { retryable: false });
          const stream = prepared ? await prepared.format : await streamSettings();
          if (disposed || connectionAttempt !== attempt) return;
          let input;
          if (camera.hasLiveStream()) {
            // 已有热摄像头流时先立即展示镜像，完成一次屏幕绘制后再等旧 RTC 清理。
            input = await camera.acquire(stream);
            if (disposed || connectionAttempt !== attempt) return;
            stage.classList.add('camera-ready');
            await waitForPreviewPaint(lifetime.signal);
            if (disposed || connectionAttempt !== attempt) return;
            await waitForXmaxCleanup();
          } else {
            await waitForXmaxCleanup();
            if (disposed || connectionAttempt !== attempt) return;
            input = await camera.acquire(stream);
            if (disposed || connectionAttempt !== attempt) return;
            stage.classList.add('camera-ready');
            await waitForPreviewPaint(lifetime.signal);
          }
          if (disposed || connectionAttempt !== attempt) return;
          playback.phase('sdk_prepare');
          const pending = preparation;
          const rawWarmed = pending ? await pending.ready : null;
          if (preparation === pending) preparation = null;
          const warmed = rawWarmed && !rawWarmed.isLost?.() ? rawWarmed : null;
          if (rawWarmed && !warmed) rawWarmed.session.disconnect().catch(() => {});
          if (disposed || connectionAttempt !== attempt) {
            warmed?.session.disconnect().catch(() => {});
            return;
          }
          playback.phase('credential');
          const credential = warmed?.credential ?? await fetchTemporaryKey(replaceKeyId);
          if (disposed || connectionAttempt !== attempt) {
            warmed?.session.disconnect().catch(() => {});
            return;
          }
          const { apiKey } = credential;
          keyId = credential.keyId;
          const activeGarment = current();
          if (!activeGarment) {
            warmed?.session.disconnect().catch(() => {});
            await finishTryon();
            return;
          }
          let s = null;
          const reportError = (error, reason) => {
            void reportDiagnostic(error, reason);
          };
          const onLost = error => {
            if (!s || session !== s) return; // 已主动断开或已被替换
            dropSession();
            reportError(error, 'sdk');
            retryOrFail(error, keyId, Boolean(replaceKeyId));
          };
          const usableWarmed = warmed && !warmed.isLost?.() ? warmed : null;
          if (warmed && !usableWarmed) warmed.session.disconnect().catch(() => {});
          const output = usableWarmed?.output ?? h('div', { class: 'tryon-output' });
          remote.append(output);
          const onReady = () => {
              if (disposed || connectionAttempt !== attempt) return;
              contextConfirmed = true;
              confirmedGarmentId = currentId;
              clearTimeout(contextTimer);
              remoteReady = true;
              playback.phase('result');
              if (phase === 'running') stage.classList.add('remote-ready');
              present();
          };
          if (usableWarmed) {
            usableWarmed.markAdopted?.();
            s = usableWarmed.session;
            s.setCallbacks(onReady, onLost);
          } else {
            playback.phase('sdk_prepare');
            s = await createXmaxSession({
              apiKey, model: TRYON_MODEL, input, preview: camera.video, format: stream, container: output,
              faceRestoration: FACE_RESTORATION, onReady, onLost,
            });
          }
          if (disposed || connectionAttempt !== attempt) {
            s.disconnect().catch(() => {});
            return;
          }
          session = s;
          playback.phase('reference');
          const refImageUrl = await ensureRefUrl(s, activeGarment, lifetime.signal);
          if (disposed || connectionAttempt !== attempt) return;
          waitForContext();
          playback.phase('generation');
          await s.start({ prompt: garmentPrompt(activeGarment), refImageUrl });
          if (disposed || connectionAttempt !== attempt) return;
          phase = 'running';
          if (remoteReady) stage.classList.add('remote-ready');
          reportBusy(true);
          waitForContext();
          present();
          hideStatus();
        } catch (error) {
          if (disposed || connectionAttempt !== attempt) return;
          void reportDiagnostic(error, 'connect_failed');
          dropSession();
          if (error?.details?.failure_stage?.startsWith('camera_')) runtimeFailure('camera');
          retryOrFail(error, keyId, Boolean(replaceKeyId));
        }
      }

      async function selectGarment(id, element) {
        if (disposed) return;
        if (phase === 'preview' || phase === 'failed') {
          snap.reset();
          phase = 'connecting';
          currentId = id;
          reconnects = 0;
          if (element) trackGarmentClick(element);
          updateBadge();
          renderRail();
          void connect();
          return;
        }
        if (id === currentId) return;
        if (phase !== 'running' || !remoteReady) {
          return;
        }
        const target = items.find((g) => g.id === id);
        if (!target) return;
        if (element) trackGarmentClick(element);
        const s = session;
        phase = 'switching';
        playback.phase('switching');
        if (sequence) timing.resetForNext();
        billing.close();
        contextConfirmed = false;
        confirmedGarmentId = null;
        currentId = id;
        renderRail();
        waitForContext();
        try {
          const refImageUrl = await ensureRefUrl(s, target, lifetime.signal);
          if (disposed || session !== s) return;
          await s.start({ prompt: garmentPrompt(target), refImageUrl });
          if (disposed || session !== s) return;
          contextConfirmed = true;
          confirmedGarmentId = id;
          clearTimeout(contextTimer);
          phase = 'running';
          playback.phase('result');
          present();
          if (remoteReady) stage.classList.add('remote-ready');
          updateBadge();
        } catch (error) {
          console.error('[tryon] 换装失败', error);
          if (disposed || session !== s) return;
          await finishTryon();
          toast('换装失败，已恢复原摄像头，请重新选择');
        }
      }

      const unregisterVoice = import.meta.env.VITE_PRODUCT_EDITION !== 'buyout' ? registerTryonControl({
        context: () => ({
          currentGarmentId: currentId || 0,
          visibleGarmentIds: items.slice(0, 12).map(item => item.id),
          canSnapshot: snap.canSnapshot(),
          isBusy: snap.isBusy(),
        }),
        select(id) {
          if (disposed || phase !== 'running' || !remoteReady || !items.some(item => item.id === id)) return { status: 'busy' };
          return { status: 'accepted', completed: selectGarment(id).then(() =>
            !disposed && phase === 'running' && currentId === id ? 'completed' : 'failed') };
        },
        openSnapshot: () => snap.openConfirmation(),
      }) : () => {};

      // 页面隐藏（壳切后台、熄屏）即结束试穿：会话不能在没人看的时候继续计费
      const onVisibility = () => {
        if (document.visibilityState === 'hidden') nav.back();
      };
      const onPageHide = () => teardown({ keepalive: true });
      document.addEventListener('visibilitychange', onVisibility);
      window.addEventListener('pagehide', onPageHide);

      function teardown({ keepalive = false } = {}) {
        if (disposed) return;
        disposed = true;
        unregisterVoice();
        if (activeSnapshotBusy === mySnapshotBusy) activeSnapshotBusy = () => false;
        playback.dispose();
        lifetime.abort();
        tryonActive = false;
        resetIdle(); // PLY-03：试穿结束后重新开始 4 分钟待机计时
        snap.dispose(); // 关闭确认层 / 二维码层并清掉倒计时
        clearTimeout(retryTimer);
        timing.dispose();
        if (preparation) {
          preparation.dispose();
          preparation = null;
        }
        if (prepared) prepared.release();
        else camera.dispose();
        billing.close({ keepalive });
        const s = session;
        session = null;
        if (s) s.disconnect().catch((error) => console.warn('[tryon] 断开异常', error));
        resetStage();
        reportBusy(false);
      }

      updateBadge();
      renderRail();
      if (!current()) {
        tryonActive = false;
        resetIdle();
        setStatus(L('没有可试穿的服饰', 'No garment selected'), [button(L('返回', 'Back'), () => nav.back(), 'btn btn-ghost')]);
      } else {
        tryonActive = true;
        void connect();
      }

      return () => {
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('pagehide', onPageHide);
        teardown({ keepalive: document.visibilityState === 'hidden' });
      };
    },
  };
}
