import { Ruler, Trash2, createElement } from 'lucide';
import { getDeviceConfig, setDeviceSizingCalibration } from '../config.js';
import { clearSizingCalibration, saveSizingCalibration } from '../consumerApi.ts';
import { button, h } from '../dom.js';
import { glassModal } from '../glass.js';
import { resetIdle } from '../idle.js';
import { L, getLocale, getUnitSystem, isEn, setUnitSystem } from '../i18n.ts';
import { CM_PER_INCH, formatHeight } from '../../../../packages/shared/src/units.ts';
import { aggregateVisualFrames, quickHoldPose, type Point, type QuickPoseState } from './bodySizing.ts';
import { createTryonCamera, tryonStream } from './tryonCamera.ts';
import type { VisualProfile } from '../../../../packages/shared/src/bodySizingEngine.ts';
import './sizing.css';

const CAL_EDGES: readonly [number, number][] = [
  [11, 12], [11, 23], [12, 24], [23, 24],
  [11, 13], [13, 15], [12, 14], [14, 16],
  [23, 25], [24, 26], [25, 27], [26, 28],
];

/**
 * 门店可选机位标定向导（受维护 PIN 保护）。
 * 打开即启动大屏竖屏预览；店员选好已知身高，在屏幕前 1.5~2.5 米自然站直（拍到头到膝盖即可，无需露双脚），1.5 秒自动完成保存。
 */
export function createSizingCalibration(
  getVerifiedPin: () => string | null,
  onOpen?: () => void,
  onClose?: () => void,
) {
  let disposed = false;
  let running = false;
  let working = false;
  let cameraActive = false;
  let worker: Worker | null = null;
  let timer = 0;
  let inferTimer = 0;
  let gen = 0;
  let hold: QuickPoseState | null = null;
  let frames: VisualProfile[] = [];
  let referenceHeight = 170;

  const videoWrap = h('div', { class: 'sizing-cal-video' });
  const guideCanvas = document.createElement('canvas');
  guideCanvas.className = 'sizing-cal-guide';
  guideCanvas.setAttribute('aria-hidden', 'true');
  const hudDot = h('span', { class: 'sizing-hud-dot' });
  const hudText = h('span', { class: 'sizing-cal-hud-text' }, '');
  const hudPill = h('div', { class: 'sizing-cal-hud', role: 'status', 'aria-live': 'polite' }, hudDot, hudText);
  const preview = h('div', { class: 'sizing-cal-preview' }, videoWrap, guideCanvas, hudPill);
  const camera = createTryonCamera(videoWrap);

  const status = h('p', { class: 'device-settings-note sizing-cal-status', role: 'status' }, '');
  const currentInfo = h('p', { class: 'device-settings-note sizing-cal-summary' });
  const heightLabel = h('span', { class: 'sizing-cal-label' }, '');
  const heightReadout = h('strong', { class: 'sizing-cal-height' }, '');
  const chipsWrap = h('div', { class: 'sizing-cal-chips' });

  const metricBtn = button('cm', () => { setUnitSystem('metric'); renderHeightUi(); }, 'sizing-seg-btn');
  const imperialBtn = button('ft / in', () => { setUnitSystem('imperial'); renderHeightUi(); }, 'sizing-seg-btn');
  const unitBar = h('div', { class: 'sizing-seg', role: 'group', 'aria-label': 'Units' }, metricBtn, imperialBtn);

  const setHeight = (next: number) => {
    referenceHeight = Math.max(120, Math.min(210, Math.round(next * 10) / 10));
    renderHeightUi();
  };

  const minusBtn = button('-1 cm', () => {
    const step = getUnitSystem() === 'imperial' ? CM_PER_INCH : 1;
    setHeight(referenceHeight - step);
  }, 'btn btn-ghost');
  const plusBtn = button('+1 cm', () => {
    const step = getUnitSystem() === 'imperial' ? CM_PER_INCH : 1;
    setHeight(referenceHeight + step);
  }, 'btn btn-ghost');

  const pinField = document.createElement('input');
  pinField.type = 'password';
  pinField.inputMode = 'numeric';
  pinField.maxLength = 6;
  const pinRow = h('div', { class: 'sizing-cal-pin', hidden: true }, pinField);

  const startBtn = button('', () => { void startCapture(); }, 'btn btn-primary');
  const trashIcon = createElement(Trash2);
  trashIcon.setAttribute('aria-hidden', 'true');
  const clearLabel = h('span', {}, '');
  const clearBtn = button([trashIcon, clearLabel], () => { void doClear(); }, 'btn btn-danger');
  const handleModalClose = () => {
    stopRuntime();
    onClose?.();
    resetIdle();
  };
  const closeBtn = button('', () => { modal.close(); handleModalClose(); }, 'btn btn-ghost');

  function setStatus(text: string, aligned = false) {
    status.textContent = text;
    hudText.textContent = text;
    hudDot.classList.toggle('is-ok', aligned);
  }

  function clearGuide() {
    const ctx = guideCanvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, guideCanvas.width, guideCanvas.height);
  }

  function drawGuide(points: Point[] | null, aligned: boolean, progress: number) {
    const rect = preview.getBoundingClientRect();
    const cw = Math.max(1, Math.round(rect.width));
    const ch = Math.max(1, Math.round(rect.height));
    if (guideCanvas.width !== cw || guideCanvas.height !== ch) {
      guideCanvas.width = cw;
      guideCanvas.height = ch;
    }
    const ctx = guideCanvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, cw, ch);

    const boxW = Math.min(cw * 0.72, ch * 0.56);
    const boxH = ch * 0.76;
    const boxX = (cw - boxW) / 2;
    const boxY = Math.max(16, (ch - boxH) * 0.38);

    ctx.save();
    ctx.strokeStyle = aligned ? '#22c55e' : 'rgba(255,255,255,0.82)';
    ctx.lineWidth = aligned ? 4 : 3;
    ctx.setLineDash(aligned ? [] : [14, 9]);
    ctx.strokeRect(boxX, boxY, boxW, boxH);
    ctx.setLineDash([]);

    if (aligned && progress > 0 && progress < 1) {
      ctx.fillStyle = 'rgba(22,163,74,0.28)';
      ctx.fillRect(boxX, boxY + boxH - 10, boxW, 10);
      ctx.fillStyle = '#22c55e';
      ctx.fillRect(boxX, boxY + boxH - 10, boxW * progress, 10);
    }

    if (points && points.length >= 33 && camera.video.videoWidth > 0 && camera.video.videoHeight > 0) {
      const vw = camera.video.videoWidth;
      const vh = camera.video.videoHeight;
      // 预览视频使用 object-fit: cover，按 cover 映射关键点坐标
      const scale = Math.max(cw / vw, ch / vh);
      const drawW = vw * scale;
      const drawH = vh * scale;
      const offX = (cw - drawW) / 2;
      const offY = (ch - drawH) / 2;
      const toXY = (p: Point) => [offX + (1 - p.x) * drawW, offY + p.y * drawH] as const;

      ctx.strokeStyle = aligned ? 'rgba(34,197,94,0.95)' : 'rgba(56,189,248,0.9)';
      ctx.lineWidth = 3.5;
      for (const [a, b] of CAL_EDGES) {
        if ((points[a].visibility ?? 0) < 0.45 || (points[b].visibility ?? 0) < 0.45) continue;
        const [ax, ay] = toXY(points[a]);
        const [bx, by] = toXY(points[b]);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
      ctx.fillStyle = '#ffffff';
      for (const idx of [0, 11, 12, 23, 24, 25, 26, 27, 28]) {
        if ((points[idx].visibility ?? 0) < 0.45) continue;
        const [x, y] = toXY(points[idx]);
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  function renderHeightUi() {
    const unit = getUnitSystem();
    metricBtn.classList.toggle('is-active', unit === 'metric');
    imperialBtn.classList.toggle('is-active', unit === 'imperial');
    heightLabel.textContent = L('店员已知身高：', 'Staff Height:');
    minusBtn.textContent = unit === 'imperial' ? '-1 in' : '-1 cm';
    plusBtn.textContent = unit === 'imperial' ? '+1 in' : '+1 cm';
    heightReadout.textContent = unit === 'imperial'
      ? `${formatHeight(referenceHeight, 'imperial')} (${Math.round(referenceHeight)} cm)`
      : `${Math.round(referenceHeight)} cm`;
    const presets = [155, 160, 165, 170, 175, 180, 185];
    chipsWrap.replaceChildren(
      ...presets.map(val => {
        const active = Math.round(referenceHeight) === val;
        return button(
          unit === 'imperial' ? formatHeight(val, 'imperial') : `${val}`,
          () => setHeight(val),
          `btn btn-ghost sizing-cal-chip${active ? ' is-active' : ''}`,
        );
      }),
    );
  }

  function refreshCurrentInfo() {
    const unit = getUnitSystem();
    const cal = getDeviceConfig().sizing?.calibration;
    pinField.placeholder = L('若维护会话过期，请补输 6 位确认口令', 'Enter 6-digit PIN if session expired');
    pinField.setAttribute('aria-label', L('标定确认口令', 'Calibration PIN'));
    startBtn.textContent = L('开始标定', 'Start Calibration');
    clearLabel.textContent = L('清除标定', 'Clear');
    closeBtn.textContent = L('关闭', 'Close');
    renderHeightUi();
    if (!running) {
      setStatus(L(
        '选好身高点「开始标定」，站 1.5~2.5 米拍到头至膝盖即可',
        'Pick height, tap Start Calibration, stand 1.5–2.5m (head to knees)',
      ));
    }
    if (cal) {
      const hText = formatHeight(cal.referenceHeightCm, unit);
      const timeText = new Date(cal.calibratedAt).toLocaleString(getLocale() === 'en' ? 'en-US' : 'zh-CN');
      currentInfo.textContent = L(
        `当前已标定：参考身高 ${hText} · 更新于 ${timeText}`,
        `Calibrated: Ref. ${hText} · Updated ${timeText}`,
      );
      clearBtn.hidden = false;
    } else {
      currentInfo.textContent = L(
        '可选功能：不标定也能正常使用首页体型尺码；标定后可自动估算顾客身高。',
        'Optional: Body & Size works without calibration; calibrating enables automatic height estimation.',
      );
      clearBtn.hidden = true;
    }
    pinRow.hidden = Boolean(getVerifiedPin());
  }

  function stopScanOnly() {
    gen++;
    running = false;
    working = false;
    hold = null;
    frames = [];
    clearTimeout(timer); timer = 0;
    clearTimeout(inferTimer); inferTimer = 0;
    worker?.terminate(); worker = null;
    startBtn.disabled = false;
  }

  function stopRuntime() {
    stopScanOnly();
    cameraActive = false;
    camera.dispose();
    clearGuide();
  }

  async function ensurePreviewOpen() {
    if (disposed || cameraActive) return;
    const token = ++gen;
    setStatus(L('正在开启摄像头预览…', 'Opening camera preview…'));
    try {
      await camera.acquire(tryonStream(null));
      if (disposed || token !== gen) return;
      cameraActive = true;
      drawGuide(null, false, 0);
      if (!running) {
        setStatus(L(
          '选好身高点「开始标定」，站 1.5~2.5 米拍到头至膝盖即可',
          'Pick height, tap Start Calibration, stand 1.5–2.5m (head to knees)',
        ));
      }
    } catch (error) {
      if (disposed || token !== gen) return;
      setStatus(error instanceof Error ? error.message : L('无法打开摄像头，请检查权限', 'Unable to open camera'));
    }
  }

  function activePin(): string | null {
    const fromGate = getVerifiedPin();
    if (fromGate && /^\d{6}$/.test(fromGate)) return fromGate;
    const typed = pinField.value.trim();
    return /^\d{6}$/.test(typed) ? typed : null;
  }

  async function doClear() {
    const pin = activePin();
    if (!pin) {
      pinRow.hidden = false;
      setStatus(L('请先输入 6 位维护 PIN 码再清除标定', 'Enter the 6-digit maintenance PIN first'));
      return;
    }
    clearBtn.disabled = true;
    try {
      await clearSizingCalibration(pin);
      setDeviceSizingCalibration(null);
      window.dispatchEvent(new Event('shanshang:data-sync'));
      refreshCurrentInfo();
      setStatus(L('已清除单机标定参数。', 'Calibration cleared.'));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : L('清除失败，请重试', 'Clear failed, please try again'));
    } finally {
      clearBtn.disabled = false;
    }
  }

  async function finishCalibration(collected: VisualProfile[]) {
    const pin = activePin();
    if (!pin) {
      pinRow.hidden = false;
      setStatus(L('维护会话已过期，请输入 6 位 PIN 码后重新点击标定', 'Maintenance session expired. Enter 6-digit PIN and retry.'));
      stopScanOnly();
      return;
    }
    try {
      const agg = aggregateVisualFrames(collected);
      const saved = await saveSizingCalibration({
        pin,
        referenceHeightCm: Math.round(referenceHeight * 10) / 10,
        headYNorm: agg.headYNorm,
        footYNorm: agg.footYNorm,
        shoulderTiltDeg: agg.shoulderSlopeDeg,
        frameWidth: camera.video.videoWidth || 720,
        frameHeight: camera.video.videoHeight || 1280,
      });
      setDeviceSizingCalibration(saved);
      window.dispatchEvent(new Event('shanshang:data-sync'));
      stopScanOnly();
      refreshCurrentInfo();
      drawGuide(null, true, 1);
      setStatus(L(
        `标定成功！参考身高 ${formatHeight(saved.referenceHeightCm, getUnitSystem())} 已保存。`,
        `Calibration saved (${formatHeight(saved.referenceHeightCm, getUnitSystem())}).`,
      ), true);
    } catch (error) {
      stopScanOnly();
      setStatus(error instanceof Error ? error.message : L('保存标定失败，请重试', 'Failed to save calibration'));
    }
  }

  function scheduleFrame(id: number) {
    clearTimeout(timer);
    if (!running || disposed || id !== gen) return;
    timer = window.setTimeout(() => { timer = 0; void tick(id); }, 220);
  }

  async function tick(id: number) {
    if (!running || working || disposed || id !== gen) return;
    working = true;
    try {
      worker ??= new Worker(new URL('./bodyPose.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (ev: MessageEvent<{
        id: number; points?: Point[]; visualFrame?: VisualProfile; error?: string; frameError?: string; initFailed?: boolean;
      }>) => {
        clearTimeout(inferTimer); inferTimer = 0;
        working = false;
        if (disposed || !running || ev.data.id !== gen) return;
        if (ev.data.error || !ev.data.points) {
          hold = null;
          frames = [];
          drawGuide(null, false, 0);
          setStatus(isEn() ? 'Step in front of the screen (head to knees visible).' : (ev.data.error || '请站到屏幕前 1.5 至 2.5 米，正对镜头'));
          if (ev.data.initFailed) { stopScanOnly(); return; }
          scheduleFrame(id);
          return;
        }
        hold = quickHoldPose(
          hold,
          ev.data.points,
          performance.now(),
          'front',
          camera.video.videoWidth || 720,
          camera.video.videoHeight || 1280,
          1500,
        );
        if (hold.aligned && ev.data.visualFrame) {
          frames.push(ev.data.visualFrame);
          if (frames.length > 8) frames.shift();
        } else if (!hold.aligned) {
          frames = [];
        }
        drawGuide(ev.data.points, hold.aligned, hold.progress);
        const pct = Math.round(hold.progress * 100);
        if (hold.aligned) {
          setStatus(L(`识别中 ${pct}% · 保持站稳不要晃动`, `Calibrating ${pct}% · Hold still`), true);
        } else {
          setStatus(isEn() ? 'Stand 1.5–2.5m away facing the screen (head to knees visible)' : (hold.hint || ev.data.frameError || '请正对屏幕自然站立'));
        }
        if (hold.ready && frames.length >= 2) {
          const snapshot = [...frames];
          running = false;
          void finishCalibration(snapshot);
          return;
        }
        scheduleFrame(id);
      };
      worker.onerror = () => {
        setStatus(L('姿态模型加载失败，请重试', 'Pose model failed to load, please retry'));
        stopScanOnly();
      };
      const bitmap = await createImageBitmap(camera.video);
      if (disposed || !running || id !== gen) { bitmap.close(); working = false; return; }
      inferTimer = window.setTimeout(() => {
        setStatus(L('识别超时，请重试', 'Detection timed out, please retry'));
        stopScanOnly();
      }, 15_000);
      worker.postMessage({
        bitmap,
        id,
        capture: true,
        allowTorsoFallback: true,
        base: new URL(`${import.meta.env.BASE_URL}head-runtime`, location.origin).href,
      }, [bitmap]);
    } catch (error) {
      working = false;
      setStatus(error instanceof Error ? error.message : L('摄像头不可用', 'Camera unavailable'));
      stopScanOnly();
    }
  }

  async function startCapture() {
    if (running || disposed) return;
    const pin = activePin();
    if (!pin) {
      pinRow.hidden = false;
      setStatus(L('请先输入 6 位维护 PIN 码', 'Enter the 6-digit maintenance PIN first'));
      return;
    }
    running = true;
    startBtn.disabled = true;
    hold = null;
    frames = [];
    const id = ++gen;
    setStatus(L('正在启动标定检测，请自然站到屏幕前 1.5 至 2.5 米…', 'Starting calibration scan, stand 1.5–2.5m away…'));
    try {
      if (!cameraActive) {
        await camera.acquire(tryonStream(null));
        cameraActive = true;
      }
      if (disposed || !running || id !== gen) return;
      drawGuide(null, false, 0);
      scheduleFrame(id);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : L('无法打开摄像头', 'Unable to open camera'));
      stopScanOnly();
    }
  }

  const modal = glassModal({
    variant: 'light',
    title: L('体型尺码 · 门店机位标定（可选）', 'Body & Size · Store Calibration (Optional)'),
    class: 'device-settings sizing-cal-modal',
    onClose: handleModalClose,
    children: [
      currentInfo,
      h('div', { class: 'sizing-cal-height-row' }, heightLabel, minusBtn, heightReadout, plusBtn, unitBar),
      chipsWrap,
      pinRow,
      preview,
      status,
      h('div', { class: 'device-settings-actions' }, closeBtn, clearBtn, startBtn),
    ],
  });

  function openModal() {
    refreshCurrentInfo();
    onOpen?.();
    modal.open();
    void ensurePreviewOpen();
  }

  const icon = createElement(Ruler);
  icon.setAttribute('aria-hidden', 'true');
  const trigger = button([icon, h('span', {}, L('进入门店机位标定（可选）', 'Open Store Calibration (Optional)'))], openModal, 'btn device-settings-row');

  refreshCurrentInfo();

  return {
    button: trigger,
    open: openModal,
    layer: modal.el,
    dispose() {
      disposed = true;
      stopRuntime();
      modal.close();
    },
  };
}
