import { Camera, Check, LoaderCircle, RotateCcw, Shirt, SlidersHorizontal, Sparkles, UserCheck, createElement, type IconNode } from 'lucide';
import { getDeviceConfig } from '../config.js';
import { loadSizeCharts, reportSizingEvent, type DeviceSizingGarment } from '../consumerApi.ts';
import { button, h } from '../dom.js';
import { mediaUrl } from '../api.js';
import { loadGarments } from '../garments.js';
import { randomUuid } from '../randomId.ts';
import { L, getLocale, getUnitSystem, isEn, setUnitSystem } from '../i18n.ts';
import { pageShell } from './layout.js';
import { createTryonCamera, tryonStream } from './tryonCamera.ts';
import { tryonEntry } from './tryon.js';
import { createTryonWardrobe } from './tryonWardrobe.ts';
import { aggregateVisualFrames, quickHoldPose, type Point, type QuickPoseState } from './bodySizing.ts';
import { clearSizingSession, setSizingSession } from './sizingSession.ts';
import type { Navigation } from './consumerCatalog.ts';
import type {
  CategoryRule,
  ClothingThickness,
  FitPreference,
  SizeChart,
} from '../../../../packages/shared/src/consumer.ts';
import { CM_PER_INCH, cmToInches, formatHeight } from '../../../../packages/shared/src/units.ts';
import {
  classifyBodyShape,
  estimateBodyMeasurements,
  estimateHeightFromCalibration,
  matchGarmentSize,
  recommendGarmentsForBody,
  type AdultGender,
  type BodyEstimateResult,
  type BodyShapeResult,
  type SizeMatchResult,
  type VisualProfile,
} from '../../../../packages/shared/src/bodySizingEngine.ts';
import './consumer.css';
import './sizing.css';

const SKELETON_EDGES: readonly [number, number][] = [
  [11, 12], [11, 23], [12, 24], [23, 24],
  [11, 13], [13, 15], [12, 14], [14, 16],
  [23, 25], [25, 27], [24, 26], [26, 28],
];

function confidenceLabel(level: string): string {
  if (isEn()) {
    if (level === 'high') return 'High Confidence';
    if (level === 'medium') return 'Medium';
    if (level === 'low') return 'Reference Only';
    return 'No Exact Size';
  }
  if (level === 'high') return '高置信度';
  if (level === 'medium') return '中置信度';
  if (level === 'low') return '仅供参考';
  return '暂无确定码';
}

export function openSizing(nav: Navigation) {
  nav.push({
    handlesLocaleChange: true,
    render(root, navigation) {
      const body = pageShell(root, navigation, {
        title: () => L('体型尺码推荐', 'Body & Size Finder'),
        subtitle: () => L('本地即时估算 · 不保存、不上传人体照片与围度', 'On-device only · Zero photos or body dimensions stored or uploaded'),
      });
      body.classList.add('sizing-scene');
      const pageTitleEl = root.querySelector('.page-title h2') as HTMLElement | null;
      const pageSubtitleEl = root.querySelector('.page-title p') as HTMLElement | null;
      const navButtons = root.querySelectorAll('.glass-navbar button');
      const navBackBtn = navButtons[0] as HTMLElement | undefined;
      const navHomeBtn = navButtons[1] as HTMLElement | undefined;

      const preview = h('div', { class: 'sizing-camera' });
      const guideCanvas = document.createElement('canvas');
      guideCanvas.className = 'sizing-guide-canvas';
      guideCanvas.setAttribute('aria-hidden', 'true');
      const progressHud = h('div', { class: 'sizing-hud' },
        h('span', { class: 'sizing-hud-dot' }),
        h('span', { class: 'sizing-hud-text' }, ''),
      );
      const hudText = progressHud.querySelector('.sizing-hud-text') as HTMLElement;
      const hudDot = progressHud.querySelector('.sizing-hud-dot') as HTMLElement;
      const stageWrap = h('div', { class: 'sizing-stage' }, preview, guideCanvas, progressHud);
      const camera = createTryonCamera(preview);

      let disposed = false;
      let worker: Worker | null = null;
      let working = false;
      let cameraOk = false;
      let mode: 'adult' | 'child' = 'adult';
      let gender: AdultGender = 'female';
      let heightCm: number | null = null;
      let heightConfidence: 'high' | 'medium' | 'low' | undefined;
      let weightKg: number | null = null;
      let clothingThickness: ClothingThickness = 'regular';
      let fitPreference: FitPreference = 'regular';
      let manualAdjusted = false;
      let manualGender = false;
      let userInteracted = false;
      let tuningOpen = false;
      let cameraFailed = false;
      let requestedView: 'front' | 'side' | null = 'front';
      let poseState: QuickPoseState | null = null;
      let frameBuffer: VisualProfile[] = [];
      let frontProfile: VisualProfile | null = null;
      let sideProfile: VisualProfile | null = null;
      let generation = 0;
      let timer = 0;
      let inferTimer = 0;
      let captureStartedAt = performance.now();
      let lastTelemetryKey = '';

      let charts: SizeChart[] = [];
      let rules: CategoryRule[] = [];
      let sizingGarments: DeviceSizingGarment[] = [];
      let selectedGarmentId: number | null = null;
      let activeEstimate: BodyEstimateResult | null = null;
      let activeShape: BodyShapeResult | null = null;

      const icon = (node: IconNode) => {
        const svg = createElement(node);
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');
        return svg;
      };

      const calibration = () => getDeviceConfig().sizing?.calibration ?? null;

      // ---------- 顶部紧凑控制栏（模式切换 + 性别快切 + 单位 + 折叠手动微调） ----------
      const quickFemaleBtn = button('', () => pickQuickGender('female'), 'sizing-seg-btn');
      const quickMaleBtn = button('', () => pickQuickGender('male'), 'sizing-seg-btn');
      const quickGenderGroup = h('div', { class: 'sizing-seg', role: 'group', 'aria-label': 'Gender' }, quickFemaleBtn, quickMaleBtn);

      const metricSegBtn = button('cm·kg', () => { setUnitSystem('metric'); }, 'sizing-seg-btn');
      const imperialSegBtn = button('ft·in·lbs', () => { setUnitSystem('imperial'); }, 'sizing-seg-btn');
      const unitSegGroup = h('div', { class: 'sizing-seg', role: 'group', 'aria-label': 'Measurement Units' }, metricSegBtn, imperialSegBtn);
      const tuneBtnText = h('span', {}, '');
      const tuneToggleBtn = button([icon(SlidersHorizontal), tuneBtnText], () => {
        tuningOpen = !tuningOpen;
        if (tuningOpen && heightCm === null) {
          heightCm = gender === 'female' ? 163 : 173;
        }
        syncControls();
        if (tuningOpen) recomputeAndRender();
      }, 'btn sizing-tune-btn');
      tuneToggleBtn.setAttribute('aria-expanded', 'false');

      const modeTabs = h('div', { class: 'sizing-tabs', role: 'tablist', 'aria-label': 'Audience' });
      const adultTab = button('', () => switchMode('adult'), 'btn sizing-tab is-active');
      const childTab = button('', () => switchMode('child'), 'btn sizing-tab');
      modeTabs.append(adultTab, childTab);

      const topBar = h(
        'div',
        { class: 'sizing-top-bar' },
        modeTabs,
        h('div', { class: 'sizing-top-tools' }, quickGenderGroup, unitSegGroup, tuneToggleBtn),
      );

      // ---------- 自动扫描等待引导卡（未完成首次扫描且未点开微调时显示） ----------
      const scanPromptTitle = h('h3', { class: 'sizing-scan-title' }, '');
      const scanPromptDesc = h('p', { class: 'sizing-scan-desc' }, '');
      const scanPromptProgressBar = h('div', { class: 'sizing-scan-progress-fill' });
      const scanPromptProgress = h('div', { class: 'sizing-scan-progress', hidden: true }, scanPromptProgressBar);
      const scanPromptAction = button('', () => {
        tuningOpen = true;
        if (heightCm === null) heightCm = gender === 'female' ? 163 : 173;
        userInteracted = true;
        syncControls();
        recomputeAndRender();
      }, 'btn sizing-scan-fallback');
      const scanPromptCard = h(
        'section',
        { class: 'sizing-scan-hero' },
        h('div', { class: 'sizing-scan-head' }, icon(Sparkles), scanPromptTitle),
        scanPromptDesc,
        scanPromptProgress,
        scanPromptAction,
      );

      // ---------- 折叠式手动微调抽屉（默认收起，零表单打扰） ----------
      const calibrationBadge = h('p', { class: 'sizing-cal-badge' });
      const heightLabelEl = h('span', { class: 'sizing-opt-label' }, '');
      const heightValueEl = h('strong', { class: 'sizing-height-val' }, '');
      const heightChipsWrap = h('div', { class: 'sizing-chip-row' });
      const heightMinusBtn = button('', () => adjustHeight(-1), 'btn sizing-step-btn');
      const heightPlusBtn = button('', () => adjustHeight(1), 'btn sizing-step-btn');
      const heightStepRow = h('div', { class: 'sizing-stepper' }, heightMinusBtn, heightValueEl, heightPlusBtn);
      const heightGroup = h('div', { class: 'sizing-opt-group' }, heightLabelEl, heightStepRow, heightChipsWrap);

      const genderLabelEl = h('span', { class: 'sizing-opt-label' }, '');
      const weightLabelEl = h('span', { class: 'sizing-opt-label' }, '');
      const clothLabelEl = h('span', { class: 'sizing-opt-label' }, '');
      const fitLabelEl = h('span', { class: 'sizing-opt-label' }, '');
      const genderRow = h('div', { class: 'sizing-chip-row' });
      const weightRow = h('div', { class: 'sizing-chip-row' });
      const clothRow = h('div', { class: 'sizing-chip-row' });
      const fitRow = h('div', { class: 'sizing-chip-row' });
      const adultOptionsWrap = h('div', { class: 'sizing-quick-opts' },
        h('div', { class: 'sizing-opt-group' }, genderLabelEl, genderRow),
        h('div', { class: 'sizing-opt-group' }, weightLabelEl, weightRow),
        h('div', { class: 'sizing-opt-group' }, clothLabelEl, clothRow),
        h('div', { class: 'sizing-opt-group' }, fitLabelEl, fitRow),
      );
      const tuningDrawer = h(
        'section',
        { class: 'sizing-tuning-drawer', hidden: true },
        calibrationBadge,
        heightGroup,
        adultOptionsWrap,
      );

      const frontBtnText = h('span', {}, '');
      const sideBtnText = h('span', {}, '');
      const resetBtnText = h('span', {}, '');
      const frontBtn = button([icon(Camera), frontBtnText], () => startViewCapture('front'), 'btn sizing-action');
      const sideBtn = button([icon(UserCheck), sideBtnText], () => startViewCapture('side'), 'btn sizing-action');
      const resetBtn = button([icon(RotateCcw), resetBtnText], () => resetAll(), 'btn sizing-action sizing-action-reset');
      const actionsRow = h('div', { class: 'sizing-actions', role: 'group', 'aria-label': 'Capture Controls' }, frontBtn, sideBtn, resetBtn);

      const garmentSelectLabelText = document.createTextNode('');
      const garmentSelect = h('select', { class: 'sizing-select' });
      const garmentSelectWrap = h('label', { class: 'sizing-select-wrap' }, garmentSelectLabelText, garmentSelect);
      const statusText = h('p', { class: 'consumer-status', role: 'status' }, '');
      const shapeCard = h('section', { class: 'sizing-card sizing-shape-card', hidden: true });
      const matchCard = h('section', { class: 'sizing-card sizing-match-card', hidden: true });
      const recSection = h('section', { class: 'sizing-recs', hidden: true });
      const privacyNote = h('p', { class: 'sizing-privacy-note' }, '');

      const resultsLeft = h('div', { class: 'sizing-results-left' }, shapeCard, matchCard, actionsRow);
      const resultsRight = h('div', { class: 'sizing-results-right' }, recSection, garmentSelectWrap);
      const resultsGrid = h('div', { class: 'sizing-results-grid' }, resultsLeft, resultsRight);

      const panel = h(
        'aside',
        { class: 'sizing-panel' },
        topBar,
        tuningDrawer,
        scanPromptCard,
        resultsGrid,
        statusText,
        privacyNote,
      );
      body.append(stageWrap, panel);

      function pickQuickGender(next: AdultGender) {
        gender = next;
        manualGender = true;
        userInteracted = true;
        if (!calibration() && !manualAdjusted) heightCm = next === 'female' ? 163 : 173;
        syncControls();
        recomputeAndRender();
      }

      function renderChipGroup<T>(
        container: HTMLElement,
        items: Array<{ value: T; label: string; isActive?: boolean }>,
        current: T,
        onSelect: (v: T) => void,
      ) {
        container.replaceChildren(
          ...items.map(item => {
            const active = item.isActive !== undefined ? item.isActive : item.value === current;
            const btn = button(item.label, () => onSelect(item.value), `btn sizing-chip${active ? ' is-active' : ''}`);
            btn.setAttribute('aria-pressed', String(active));
            return btn;
          }),
        );
      }

      function renderHeightChips() {
        const unit = getUnitSystem();
        const list = mode === 'child'
          ? [100, 110, 120, 130, 140, 150]
          : gender === 'female' ? [155, 160, 165, 170, 175] : [165, 170, 175, 180, 185];
        renderChipGroup(
          heightChipsWrap,
          list.map(v => ({
            value: v,
            label: unit === 'imperial' ? formatHeight(v, 'imperial') : `${v}cm`,
            isActive: heightCm !== null && Math.abs(heightCm - v) <= 1.3,
          })),
          heightCm,
          v => {
            heightCm = v;
            heightConfidence = undefined;
            manualAdjusted = true;
            userInteracted = true;
            syncControls();
            recomputeAndRender();
          },
        );
      }

      function adjustHeight(stepDir: number) {
        const minH = mode === 'child' ? 80 : 130;
        const maxH = mode === 'child' ? 165 : 210;
        const base = heightCm ?? (mode === 'child' ? 120 : gender === 'female' ? 163 : 173);
        const deltaCm = getUnitSystem() === 'imperial' ? stepDir * CM_PER_INCH : stepDir;
        heightCm = Math.max(minH, Math.min(maxH, Math.round((base + deltaCm) * 10) / 10));
        heightConfidence = undefined;
        manualAdjusted = true;
        userInteracted = true;
        syncControls();
        recomputeAndRender();
      }

      function syncShellCopy() {
        if (pageTitleEl) pageTitleEl.textContent = L('体型尺码推荐', 'Body & Size Finder');
        if (pageSubtitleEl) pageSubtitleEl.textContent = L('本地即时估算 · 不保存、不上传人体照片与围度', 'On-device only · Zero photos or body dimensions stored or uploaded');
        if (navBackBtn) navBackBtn.textContent = L('‹ 返回', '‹ Back');
        if (navHomeBtn) navHomeBtn.textContent = L('返回首页', 'Home');
        if (!frontProfile && !sideProfile) {
          hudText.textContent = mode === 'child'
            ? L('童装仅支持手选身高查表，不使用摄像头采集', 'Kids mode uses height lookup only — camera scan disabled')
            : L('请站在屏幕前 1.5 至 2.5 米，拍到头至膝盖即可', 'Stand 1.5–2.5m from screen (head to knees visible)');
          statusText.textContent = mode === 'child'
            ? L('已切换至童装手选身高查表模式，请选择儿童身高与目标童装。', 'Kids height-lookup mode active. Select height and garment below.')
            : L('正对屏幕站进引导框，1 到 2 秒即可给出体型与尺码建议。', 'Face the screen inside the frame — 1–2s scan gives body-shape & size guidance.');
        }
      }

      function hasAdultResult(): boolean {
        return Boolean(frontProfile || sideProfile || userInteracted || cameraFailed);
      }

      function syncControls() {
        const unit = getUnitSystem();

        metricSegBtn.classList.toggle('is-active', unit === 'metric');
        imperialSegBtn.classList.toggle('is-active', unit === 'imperial');

        adultTab.textContent = L('自动识别', 'Auto Scan');
        childTab.textContent = L('童装（手选身高）', 'Kids (Height Only)');
        adultTab.classList.toggle('is-active', mode === 'adult');
        childTab.classList.toggle('is-active', mode === 'child');

        const adultReady = hasAdultResult();
        quickGenderGroup.hidden = mode === 'child';
        quickFemaleBtn.textContent = L('女装', 'Women');
        quickMaleBtn.textContent = L('男装', 'Men');
        quickFemaleBtn.classList.toggle('is-active', gender === 'female');
        quickMaleBtn.classList.toggle('is-active', gender === 'male');

        tuneToggleBtn.hidden = mode === 'child';
        tuneToggleBtn.classList.toggle('is-active', tuningOpen);
        tuneToggleBtn.setAttribute('aria-expanded', String(tuningOpen));
        tuneBtnText.textContent = tuningOpen
          ? L('收起微调', 'Hide Tuning')
          : L('手动微调', 'Fine-Tune');

        const showDrawer = mode === 'child' || tuningOpen;
        tuningDrawer.hidden = !showDrawer;
        adultOptionsWrap.hidden = mode === 'child';
        calibrationBadge.hidden = mode === 'adult' && !tuningOpen;
        scanPromptCard.hidden = mode === 'child' || adultReady || tuningOpen;
        actionsRow.hidden = mode === 'child' || !adultReady;
        garmentSelectWrap.hidden = mode === 'adult' && !adultReady && !tuningOpen;
        resultsGrid.hidden = mode === 'adult' && !adultReady && !tuningOpen;
        panel.classList.toggle('has-results', mode === 'adult' && adultReady && !tuningOpen);
        statusText.hidden = mode === 'adult' && !adultReady && !tuningOpen && !cameraFailed;
        stageWrap.classList.toggle('is-child-mode', mode === 'child');

        scanPromptTitle.textContent = L(
          '站到镜头前 1.5 秒，自动识别体型与尺码',
          'Stand in front of the camera for 1.5s',
        );
        scanPromptDesc.textContent = calibration()
          ? L('免填任何信息 · 自动估算身高、分析体型并匹配尺码', 'Zero input needed · Automatically estimates height, body shape, and size')
          : L('免填身高体重 · 拍到头至膝盖即可自动分析体型并推荐穿搭', 'No form required · Head-to-knee scan generates body shape and outfit picks');
        scanPromptAction.textContent = L('不方便拍照？点此手动点选身高', 'Prefer manual entry? Tap to pick height');

        heightLabelEl.textContent = L('身高（可一键微调）', 'Height (Tap to Fine-Tune)');
        heightMinusBtn.textContent = unit === 'imperial' ? '-1 in' : '-1 cm';
        heightPlusBtn.textContent = unit === 'imperial' ? '+1 in' : '+1 cm';
        genderLabelEl.textContent = L('性别', 'Gender');
        weightLabelEl.textContent = L('体重参考（可选）', 'Weight (Optional)');
        clothLabelEl.textContent = L('当前衣着', 'Current Layer');
        fitLabelEl.textContent = L('穿着偏好', 'Fit Preference');
        frontBtnText.textContent = L('重拍正面', 'Front Scan');
        sideBtnText.textContent = L('补拍侧面', 'Side Scan');
        resetBtnText.textContent = L('重新采集', 'Reset');
        garmentSelectLabelText.textContent = L('指定服饰查码', 'Check Specific Item');
        garmentSelect.setAttribute('aria-label', L('选择目标服饰', 'Select target garment'));
        privacyNote.textContent = L(
          '仅作穿搭体型与尺码参考，非精确量体或医疗评估；页面离开或待机后自动清空。',
          'For styling and sizing guidance only — not tailoring or medical advice. Automatically cleared on exit or idle.',
        );

        const cal = calibration();
        if (mode === 'child') {
          calibrationBadge.textContent = L(
            '童装保护模式：不启用摄像头视觉量体，请直接点选儿童身高查品牌尺码表。',
            'Kids privacy mode: camera scanning is disabled. Tap child height below to look up the brand size chart.',
          );
        } else if (cal) {
          const hRef = formatHeight(cal.referenceHeightCm, unit);
          calibrationBadge.textContent = L(
            `已启用门店机位标定（参考 ${hRef}）· 站好自动估身高，可随时微调`,
            `Store calibration active (Ref. ${hRef}) · Height auto-estimated, adjust anytime`,
          );
        } else {
          calibrationBadge.textContent = L(
            '当前设备尚未机位标定 · 已自动启用快捷身高档位，点选后即可精准匹配',
            'Device not calibrated · Quick height chips enabled for instant matching',
          );
        }
        heightValueEl.textContent = heightCm !== null
          ? formatHeight(heightCm, unit)
          : L('请点选或站入框内', 'Tap or step in frame');
        renderHeightChips();

        renderChipGroup(genderRow, [
          { value: 'female' as AdultGender, label: L('女装', 'Women') },
          { value: 'male' as AdultGender, label: L('男装', 'Men') },
        ], gender, v => {
          gender = v;
          manualGender = true;
          userInteracted = true;
          if (!calibration() && !manualAdjusted) heightCm = v === 'female' ? 163 : 173;
          syncControls();
          recomputeAndRender();
        });

        const weights: Array<{ value: number | null; label: string }> = unit === 'imperial'
          ? (gender === 'female'
            ? [
              { value: null, label: L('不填', 'Skip') },
              { value: 45.4, label: '100 lbs' },
              { value: 52.2, label: '115 lbs' },
              { value: 59.0, label: '130 lbs' },
              { value: 65.8, label: '145 lbs' },
              { value: 74.8, label: '165+ lbs' },
            ]
            : [
              { value: null, label: L('不填', 'Skip') },
              { value: 59.0, label: '130 lbs' },
              { value: 65.8, label: '145 lbs' },
              { value: 74.8, label: '165 lbs' },
              { value: 81.6, label: '180 lbs' },
              { value: 93.0, label: '205+ lbs' },
            ])
          : (gender === 'female'
            ? [
              { value: null, label: L('不填', 'Skip') },
              { value: 45, label: '45kg' },
              { value: 52, label: '52kg' },
              { value: 58, label: '58kg' },
              { value: 65, label: '65kg' },
              { value: 74, label: '74kg+' },
            ]
            : [
              { value: null, label: L('不填', 'Skip') },
              { value: 58, label: '58kg' },
              { value: 66, label: '66kg' },
              { value: 74, label: '74kg' },
              { value: 82, label: '82kg' },
              { value: 92, label: '92kg+' },
            ]);
        renderChipGroup(
          weightRow,
          weights.map(w => ({
            ...w,
            isActive: w.value === null
              ? weightKg === null
              : weightKg !== null && Math.abs(weightKg - w.value) <= 1.6,
          })),
          weightKg,
          v => {
            weightKg = v;
            userInteracted = true;
            syncControls();
            recomputeAndRender();
          },
        );

        renderChipGroup(clothRow, [
          { value: 'thin' as ClothingThickness, label: L('贴身薄衣', 'Light Layer') },
          { value: 'regular' as ClothingThickness, label: L('常规单衣', 'Regular') },
          { value: 'heavy_coat' as ClothingThickness, label: L('厚外套', 'Heavy Coat') },
        ], clothingThickness, v => {
          clothingThickness = v;
          userInteracted = true;
          syncControls();
          recomputeAndRender();
        });

        renderChipGroup(fitRow, [
          { value: 'slim' as FitPreference, label: L('偏修身', 'Slim') },
          { value: 'regular' as FitPreference, label: L('常规合身', 'Regular') },
          { value: 'loose' as FitPreference, label: L('偏宽松', 'Relaxed') },
        ], fitPreference, v => {
          fitPreference = v;
          userInteracted = true;
          syncControls();
          recomputeAndRender();
        });

        frontBtn.disabled = working;
        sideBtn.disabled = working || !frontProfile;
        frontBtn.querySelector('svg')?.replaceWith(icon(working && requestedView === 'front' ? LoaderCircle : frontProfile ? Check : Camera));
        sideBtn.querySelector('svg')?.replaceWith(icon(working && requestedView === 'side' ? LoaderCircle : sideProfile ? Check : UserCheck));
      }

      function switchMode(next: 'adult' | 'child') {
        if (mode === next) return;
        mode = next;
        generation++;
        clearTimeout(timer); timer = 0;
        clearTimeout(inferTimer); inferTimer = 0;
        working = false;
        poseState = null;
        frameBuffer = [];
        if (mode === 'child') {
          requestedView = null;
          heightCm = 120;
          heightConfidence = undefined;
          clearGuideCanvas();
          hudText.textContent = L('童装仅支持手选身高查表，不使用摄像头采集', 'Kids mode uses height lookup only — camera scan disabled');
          statusText.textContent = L('已切换至童装手选身高查表模式，请选择儿童身高与目标童装。', 'Kids height-lookup mode active. Select height and garment below.');
        } else {
          heightCm = calibration() ? null : (gender === 'female' ? 163 : 173);
          requestedView = 'front';
          statusText.textContent = L('正对屏幕站进引导框，1 到 2 秒即可给出体型与尺码建议。', 'Face the screen inside the frame — 1–2s scan gives body-shape & size guidance.');
          scheduleNextScan();
        }
        renderGarmentSelect();
        syncControls();
        recomputeAndRender();
      }

      function startViewCapture(view: 'front' | 'side') {
        if (mode === 'child' || disposed) return;
        if (view === 'side' && !frontProfile) {
          statusText.textContent = L('请先完成正面快速采集，再转身补拍侧面。', 'Complete the front scan first, then turn 90° for a side scan.');
          return;
        }
        requestedView = view;
        generation++;
        poseState = null;
        frameBuffer = [];
        captureStartedAt = performance.now();
        statusText.textContent = view === 'front'
          ? L('请正对屏幕站入引导框，保持 1.5 秒…', 'Face the screen inside the frame and hold for 1.5s…')
          : L('请转身 90 度侧对屏幕，保持 1.5 秒…', 'Turn 90° sideways inside the frame and hold for 1.5s…');
        syncControls();
        scheduleNextScan();
      }

      function resetAll() {
        generation++;
        poseState = null;
        frameBuffer = [];
        frontProfile = null;
        sideProfile = null;
        activeEstimate = null;
        activeShape = null;
        manualAdjusted = false;
        manualGender = false;
        userInteracted = false;
        tuningOpen = false;
        clearSizingSession();
        captureStartedAt = performance.now();
        if (mode === 'adult') {
          heightCm = calibration() ? null : (gender === 'female' ? 163 : 173);
          requestedView = 'front';
          statusText.textContent = L('已重置，请正对屏幕站入引导框重新采集。', 'Reset complete. Step into the guide frame to scan again.');
          scheduleNextScan();
        } else {
          heightCm = 120;
        }
        scanPromptProgress.hidden = true;
        scanPromptProgressBar.style.width = '0%';
        shapeCard.hidden = true;
        matchCard.hidden = true;
        recSection.hidden = true;
        syncControls();
      }

      function clearGuideCanvas() {
        const ctx2d = guideCanvas.getContext('2d');
        if (ctx2d) ctx2d.clearRect(0, 0, guideCanvas.width, guideCanvas.height);
      }

      function drawGuide(points: Point[] | null, aligned: boolean, progress: number) {
        const rect = stageWrap.getBoundingClientRect();
        const cw = Math.max(1, Math.round(rect.width));
        const ch = Math.max(1, Math.round(rect.height));
        if (guideCanvas.width !== cw || guideCanvas.height !== ch) {
          guideCanvas.width = cw;
          guideCanvas.height = ch;
        }
        const ctx2d = guideCanvas.getContext('2d');
        if (!ctx2d) return;
        ctx2d.clearRect(0, 0, cw, ch);
        if (mode === 'child') return;

        const isPortraitStage = window.innerHeight >= window.innerWidth || window.innerWidth <= 780;
        const boxW = isPortraitStage ? Math.min(cw * 0.68, ch * 0.54) : Math.min(cw * 0.42, ch * 0.42);
        const boxH = isPortraitStage ? ch * 0.80 : ch * 0.82;
        const boxX = isPortraitStage ? (cw - boxW) / 2 : Math.max(24, (cw * 0.56 - boxW) / 2);
        const boxY = (ch - boxH) / 2;

        ctx2d.save();
        ctx2d.strokeStyle = aligned ? '#16a34a' : 'rgba(255,255,255,0.78)';
        ctx2d.lineWidth = aligned ? 4 : 2.5;
        ctx2d.setLineDash(aligned ? [] : [12, 8]);
        ctx2d.strokeRect(boxX, boxY, boxW, boxH);

        ctx2d.setLineDash([]);
        ctx2d.strokeStyle = aligned ? '#22c55e' : 'rgba(255,255,255,0.65)';
        ctx2d.beginPath();
        ctx2d.moveTo(boxX + 18, boxY + boxH - 12);
        ctx2d.lineTo(boxX + boxW - 18, boxY + boxH - 12);
        ctx2d.stroke();

        if (aligned && progress > 0 && progress < 1) {
          ctx2d.fillStyle = 'rgba(22,163,74,0.22)';
          ctx2d.fillRect(boxX, boxY + boxH - 8, boxW, 8);
          ctx2d.fillStyle = '#16a34a';
          ctx2d.fillRect(boxX, boxY + boxH - 8, boxW * progress, 8);
        }

        if (points && points.length >= 33 && camera.video.videoWidth > 0 && camera.video.videoHeight > 0) {
          const vw = camera.video.videoWidth;
          const vh = camera.video.videoHeight;
          const scale = Math.min(cw / vw, ch / vh);
          const drawW = vw * scale;
          const drawH = vh * scale;
          const offX = (cw - drawW) / 2;
          const offY = (ch - drawH) / 2;
          const toXY = (p: Point) => [offX + (1 - p.x) * drawW, offY + p.y * drawH] as const;

          ctx2d.strokeStyle = aligned ? 'rgba(34,197,94,0.9)' : 'rgba(56,189,248,0.85)';
          ctx2d.lineWidth = 3;
          for (const [a, b] of SKELETON_EDGES) {
            if ((points[a].visibility ?? 0) < 0.5 || (points[b].visibility ?? 0) < 0.5) continue;
            const [ax, ay] = toXY(points[a]);
            const [bx, by] = toXY(points[b]);
            ctx2d.beginPath();
            ctx2d.moveTo(ax, ay);
            ctx2d.lineTo(bx, by);
            ctx2d.stroke();
          }
          ctx2d.fillStyle = '#ffffff';
          for (const idx of [0, 11, 12, 23, 24, 25, 26, 27, 28]) {
            if ((points[idx].visibility ?? 0) < 0.45) continue;
            const [x, y] = toXY(points[idx]);
            ctx2d.beginPath();
            ctx2d.arc(x, y, 4.5, 0, Math.PI * 2);
            ctx2d.fill();
          }
        }
        ctx2d.restore();
      }

      function renderGarmentSelect() {
        const filtered = sizingGarments.filter(g => (mode === 'child' ? g.gender === 'kid' : g.gender !== 'kid'));
        garmentSelect.replaceChildren(
          h('option', { value: '' }, filtered.length
            ? L('请选择目标服饰（也可看下方推荐）', 'Choose an item (or browse picks below)')
            : L('暂无可用服饰', 'No items available')),
          ...filtered.map(g =>
            h('option', { value: String(g.id) }, `${g.title}${g.sizeChartId === null ? L('（暂无品牌尺码表）', ' (No Size Chart)') : ''}`),
          ),
        );
        if (selectedGarmentId && filtered.some(g => g.id === selectedGarmentId)) {
          garmentSelect.value = String(selectedGarmentId);
        } else if (filtered.length) {
          const firstLinked = filtered.find(g => g.sizeChartId !== null) ?? filtered[0];
          selectedGarmentId = firstLinked.id;
          garmentSelect.value = String(firstLinked.id);
        } else {
          selectedGarmentId = null;
        }
      }

      async function jumpToTryon(targetGarmentId: number) {
        try {
          const allGarments = await loadGarments({ force: false });
          if (disposed) return;
          const target = allGarments.find((g: { id: number }) => g.id === targetGarmentId);
          if (!target) {
            statusText.textContent = L('该服饰暂不可试穿，请选择其他款式。', 'This item is unavailable for try-on right now.');
            return;
          }
          const wardrobe = createTryonWardrobe();
          wardrobe.add(target.id);
          navigation.push(tryonEntry([target], target.id, 'ai', null, wardrobe, false));
        } catch (error) {
          statusText.textContent = error instanceof Error ? error.message : L('跳转试穿失败，请重试', 'Failed to launch try-on');
        }
      }

      function recomputeAndRender(emitTelemetry = false) {
        const locale = getLocale();
        const chartsById = new Map(charts.map(c => [c.id, c]));
        const rulesByCat = new Map(rules.map(r => [r.categoryId, r]));

        if (mode === 'child') {
          shapeCard.hidden = true;
          recSection.hidden = true;
          const target = sizingGarments.find(g => g.id === selectedGarmentId);
          const chart = target?.sizeChartId ? chartsById.get(target.sizeChartId) : null;
          const rule = target ? rulesByCat.get(target.categoryId) : null;
          const match = matchGarmentSize(chart, rule, {
            overallConfidence: 'high',
            measurements: heightCm ? { height: { value: heightCm, sigma: 1, source: 'manual' } } : {},
            isChildManual: true,
          }, fitPreference, locale);
          renderMatchCard(target ?? null, chart ?? null, match);
          return;
        }

        if (heightCm === null || !hasAdultResult()) {
          shapeCard.hidden = true;
          matchCard.hidden = true;
          recSection.hidden = true;
          return;
        }

        try {
          activeEstimate = estimateBodyMeasurements({
            heightCm,
            weightKg,
            gender,
            clothingThickness,
            front: frontProfile,
            side: sideProfile,
            heightConfidence,
            locale,
          });
          activeShape = classifyBodyShape({ front: frontProfile, estimate: activeEstimate, locale });
        } catch (error) {
          statusText.textContent = error instanceof Error ? error.message : L('估算失败，请调整参数', 'Unable to estimate; adjust inputs');
          return;
        }

        const unit = getUnitSystem();
        const fmtDim = (val?: number) => {
          if (val === undefined || !Number.isFinite(val)) return '--';
          return unit === 'imperial' ? `${cmToInches(val, 1)}"` : `${Math.round(val)} cm`;
        };
        const m = activeEstimate.measurements;
        const metricItems: Array<[string, string]> = [
          [calibration() && !manualAdjusted ? L('估算身高', 'Est. Height') : L('参考身高', 'Ref. Height'), formatHeight(activeEstimate.heightCm, unit)],
          [L('估算胸围', 'Chest'), fmtDim(m.chest?.value)],
          [L('估算腰围', 'Waist'), fmtDim(m.waist?.value)],
          [L('估算臀围', 'Hip'), fmtDim(m.hip?.value)],
          [L('估算肩宽', 'Shoulder'), fmtDim(m.shoulder?.value)],
        ];
        const metricsGrid = h(
          'div',
          { class: 'sizing-metrics-grid' },
          ...metricItems.map(([label, val]) =>
            h('div', { class: 'sizing-metric-pill' },
              h('span', { class: 'sizing-metric-label' }, label),
              h('strong', { class: 'sizing-metric-val' }, val),
            ),
          ),
        );

        shapeCard.hidden = false;
        shapeCard.replaceChildren(
          h('div', { class: 'sizing-card-head' },
            h('span', { class: 'sizing-badge-shape' }, [icon(Sparkles), h('span', {}, activeShape.shapeLabel)]),
            h('span', { class: 'sizing-badge-sub' }, activeShape.shoulderLabel),
          ),
          metricsGrid,
          h('p', { class: 'sizing-shape-summary' }, activeShape.summary),
          h('ul', { class: 'sizing-advice-list' }, ...activeShape.stylingAdvice.map(line => h('li', {}, line))),
          ...(activeEstimate.confidenceNotes.length
            ? [h('p', { class: 'sizing-conf-note' }, activeEstimate.confidenceNotes[0])]
            : []),
        );

        const matchesByGarmentId = new Map<number, SizeMatchResult>();
        for (const g of sizingGarments) {
          if (g.gender === 'kid') continue;
          const c = g.sizeChartId !== null ? chartsById.get(g.sizeChartId) : null;
          const r = rulesByCat.get(g.categoryId);
          matchesByGarmentId.set(g.id, matchGarmentSize(c, r, activeEstimate, fitPreference, locale));
        }
        if (userInteracted || frontProfile || sideProfile) {
          setSizingSession({
            estimate: activeEstimate,
            bodyShape: activeShape,
            fitPreference,
            matchesByGarmentId,
          });
        }

        const target = sizingGarments.find(g => g.id === selectedGarmentId) ?? null;
        const targetChart = target?.sizeChartId ? chartsById.get(target.sizeChartId) ?? null : null;
        const targetMatch = target
          ? (matchesByGarmentId.get(target.id) ?? matchGarmentSize(targetChart, target ? rulesByCat.get(target.categoryId) : null, activeEstimate, fitPreference, locale))
          : null;
        if (targetMatch) renderMatchCard(target, targetChart, targetMatch);

        const ranked = recommendGarmentsForBody(sizingGarments, chartsById, rulesByCat, activeEstimate, activeShape, fitPreference, 4, locale);
        if (ranked.length) {
          recSection.hidden = false;
          recSection.replaceChildren(
            h('h3', { class: 'sizing-recs-title' }, L('契合你体型的推荐试穿', 'Recommended For Your Silhouette')),
            h('div', { class: 'sizing-recs-grid' }, ...ranked.map(item =>
              h('div', { class: 'sizing-rec-card' },
                item.garment.imagePath
                  ? h('img', { src: mediaUrl(item.garment.imagePath), alt: '', class: 'sizing-rec-img', draggable: false })
                  : h('div', { class: 'sizing-rec-img is-empty' }),
                h('div', { class: 'sizing-rec-meta' },
                  h('p', { class: 'sizing-rec-name' }, item.garment.title),
                  h('span', { class: 'sizing-rec-badge' }, item.badgeText),
                  h('p', { class: 'sizing-rec-hint' }, item.matchHint),
                ),
                button([icon(Shirt), h('span', {}, L('一键试穿', 'Try On'))], () => { void jumpToTryon(item.garment.id); }, 'btn sizing-rec-tryon'),
              ),
            )),
          );
        } else {
          recSection.hidden = true;
        }

        if (emitTelemetry && activeShape) {
          const topTarget = target ?? ranked[0]?.garment ?? null;
          const topMatch = targetMatch ?? ranked[0]?.sizeMatch ?? null;
          const key = `${topTarget?.id ?? 0}:${topMatch?.primary ?? 'NONE'}:${activeShape.shape}:${Boolean(sideProfile)}`;
          if (key !== lastTelemetryKey) {
            lastTelemetryKey = key;
            const elapsedSec = (performance.now() - captureStartedAt) / 1000;
            const durationBucket = elapsedSec <= 5 ? 'fast' : elapsedSec <= 15 ? 'normal' : 'slow';
            void reportSizingEvent({
              requestId: randomUuid(),
              categoryId: topTarget?.categoryId || null,
              garmentId: topTarget?.id || null,
              recommendedLabel: topMatch?.primary ?? null,
              alternateLabel: topMatch?.alternate ?? null,
              confidence: topMatch?.confidence ?? 'none',
              bodyShape: activeShape.shape,
              usedSideView: Boolean(sideProfile),
              manualAdjusted,
              durationBucket,
            });
          }
        }
      }

      function renderMatchCard(target: DeviceSizingGarment | null, chart: SizeChart | null, match: SizeMatchResult) {
        matchCard.hidden = false;
        const prim = match.displayPrimary || match.primary;
        const alt = match.displayAlternate || match.alternate;
        const sizeDisplay = prim
          ? `${prim}${alt ? L(`（备选 ${alt}）`, ` (Alt. ${alt})`) : ''}`
          : L('暂无确定尺码', 'No Definitive Size');
        matchCard.replaceChildren(
          h('div', { class: 'sizing-card-head' },
            h('strong', { class: 'sizing-size-main' }, sizeDisplay),
            h('span', { class: `sizing-conf-pill is-${match.confidence}` }, confidenceLabel(match.confidence)),
          ),
          h('p', { class: 'sizing-match-brand' }, chart ? `${chart.brand} · ${target?.title ?? ''}` : (target?.title ?? L('未选择服饰', 'No item selected'))),
          h('p', { class: 'sizing-match-reason' }, match.reason),
          ...(match.fitNotes.length ? [h('ul', { class: 'sizing-fit-notes' }, ...match.fitNotes.map(n => h('li', {}, n)))] : []),
          ...(target && target.gender !== 'kid'
            ? [button([icon(Shirt), h('span', {}, L('立即试穿该款', 'Try On This Item'))], () => { void jumpToTryon(target.id); }, 'btn sizing-action-primary sizing-tryon-cta')]
            : []),
        );
      }

      function scheduleNextScan() {
        clearTimeout(timer);
        timer = 0;
        if (disposed || mode === 'child' || !cameraOk || working || document.hidden || !requestedView) return;
        timer = window.setTimeout(() => { timer = 0; void scan(); }, 220);
      }

      async function scan() {
        if (disposed || mode === 'child' || !cameraOk || working || document.hidden || !requestedView) return;
        working = true;
        const id = generation;
        const view = requestedView;
        syncControls();

        function resetWorker(message: string) {
          clearTimeout(inferTimer); inferTimer = 0;
          working = false;
          poseState = null;
          frameBuffer = [];
          worker?.terminate(); worker = null;
          syncControls();
          if (!disposed) {
            statusText.textContent = message;
            hudText.textContent = message;
          }
        }

        try {
          await cameraReady;
          if (disposed) return;
          worker ??= new Worker(new URL('./bodyPose.worker.ts', import.meta.url), { type: 'module' });
          worker.onmessage = (event: MessageEvent<{
            id: number; points?: Point[]; visualFrame?: VisualProfile; error?: string; frameError?: string; initFailed?: boolean;
          }>) => {
            clearTimeout(inferTimer); inferTimer = 0;
            if (disposed) return;
            working = false;
            if (event.data.id !== generation || document.hidden || mode === 'child') {
              syncControls();
              scheduleNextScan();
              return;
            }
            if (event.data.error || !event.data.points) {
              poseState = null;
              frameBuffer = [];
              drawGuide(null, false, 0);
              hudDot.classList.remove('is-ok');
              hudText.textContent = event.data.initFailed
                ? L('模型加载失败，已展开下方点选身高体重推荐尺码', 'Model failed to load — opened manual height & weight chips.')
                : (isEn() ? 'Stand 1.5–2.5m away inside the frame' : (event.data.error ?? '请站在屏幕前 1.5 至 2.5 米'));
              statusText.textContent = hudText.textContent;
              if (event.data.initFailed) {
                cameraFailed = true;
                tuningOpen = true;
                if (heightCm === null) heightCm = gender === 'female' ? 163 : 173;
                recomputeAndRender();
              }
              syncControls();
              if (!event.data.initFailed) scheduleNextScan();
              return;
            }
            poseState = quickHoldPose(
              poseState,
              event.data.points,
              performance.now(),
              view,
              camera.video.videoWidth || 720,
              camera.video.videoHeight || 1280,
              1500,
              frontProfile?.shoulderRatio,
            );
            if (poseState.aligned && event.data.visualFrame) {
              frameBuffer.push(event.data.visualFrame);
              if (frameBuffer.length > 10) frameBuffer.shift();
            } else if (!poseState.aligned) {
              frameBuffer = [];
            }

            drawGuide(event.data.points, poseState.aligned, poseState.progress);
            hudDot.classList.toggle('is-ok', poseState.aligned);
            scanPromptProgress.hidden = !poseState.aligned;
            scanPromptProgressBar.style.width = `${Math.round(poseState.progress * 100)}%`;
            hudText.textContent = poseState.aligned
              ? L(`${view === 'front' ? '正面' : '侧面'}采集 ${Math.round(poseState.progress * 100)}%`, `${view === 'front' ? 'Front' : 'Side'} scan ${Math.round(poseState.progress * 100)}%`)
              : L(poseState.hint || event.data.frameError || '请自然正对屏幕站立', view === 'front' ? 'Face the screen (head to knees visible)' : 'Turn 90° sideways inside the frame');

            if (poseState.ready && frameBuffer.length >= 2) {
              const aggregated = aggregateVisualFrames(frameBuffer);
              if (view === 'front') {
                frontProfile = aggregated;
                const cal = calibration();
                let calibratedH: number | null = null;
                if (cal && !manualAdjusted) {
                  try {
                    const estH = estimateHeightFromCalibration(cal, aggregated.headYNorm, aggregated.footYNorm);
                    calibratedH = estH.heightCm;
                    heightCm = estH.heightCm;
                    heightConfidence = estH.confidence;
                  } catch {
                    calibratedH = null;
                  }
                }
                // 顾客未手动指定性别且门店兼售男女装时，按视觉肩臀比与标定身高自动推算默认性别与参考身高
                if (!manualGender) {
                  const adultGenders = new Set(sizingGarments.filter(g => g.gender === 'female' || g.gender === 'male').map(g => g.gender));
                  if (adultGenders.size !== 1) {
                    const shHip = aggregated.shoulderPx / Math.max(1, aggregated.hipPx);
                    if ((calibratedH !== null && calibratedH >= 173) || (shHip >= 1.12 && aggregated.shoulderRatio >= 0.215)) {
                      gender = 'male';
                    } else if ((calibratedH !== null && calibratedH <= 162) || shHip <= 1.03) {
                      gender = 'female';
                    }
                  }
                }
                if (calibratedH === null && !manualAdjusted) {
                  heightCm = gender === 'male' ? 173 : 163;
                }
                statusText.textContent = L(
                  '正面自动识别完成！左侧为体型与三围参考，右侧可直接一键试穿。',
                  'Front scan complete! Body metrics on left, instant try-on picks on right.',
                );
              } else {
                sideProfile = aggregated;
                statusText.textContent = L(
                  '侧面补拍完成！已融合正侧面特征并提升推荐置信度。',
                  'Side scan complete! Front + side measurements fused for higher confidence.',
                );
              }
              requestedView = null;
              poseState = null;
              frameBuffer = [];
              scanPromptProgress.hidden = true;
              hudText.textContent = L('采集已完成 · 左侧查看体型数据，右侧一键试穿', 'Scan complete · View metrics on left, try on right');
              syncControls();
              recomputeAndRender(true);
              return;
            }
            syncControls();
            scheduleNextScan();
          };
          worker.onerror = () => resetWorker(L('姿态模型加载异常，可直接点选右侧身高体重获取尺码建议', 'Pose model unavailable — tap height & weight chips for size guidance.'));
          worker.onmessageerror = () => resetWorker(L('姿态模型响应异常，请重试', 'Pose model response error — please retry.'));
          const bitmap = await createImageBitmap(camera.video);
          if (disposed || id !== generation) { bitmap.close(); working = false; return; }
          inferTimer = window.setTimeout(() => resetWorker(L('人体识别超时，可直接点选身高体重获取尺码建议', 'Scan timed out — tap height & weight chips for size guidance.')), 15_000);
          worker.postMessage({
            bitmap,
            id,
            capture: true,
            base: new URL(`${import.meta.env.BASE_URL}head-runtime`, location.origin).href,
          }, [bitmap]);
        } catch (error) {
          clearTimeout(inferTimer); inferTimer = 0;
          working = false;
          syncControls();
          statusText.textContent = error instanceof Error ? error.message : L('摄像头不可用，可直接点选身高体重获取建议', 'Camera unavailable — tap height & weight chips for guidance.');
        }
      }

      garmentSelect.addEventListener('change', () => {
        selectedGarmentId = garmentSelect.value ? Number(garmentSelect.value) : null;
        recomputeAndRender();
      });

      const onLocaleChange = () => {
        if (disposed) return;
        syncShellCopy();
        renderGarmentSelect();
        syncControls();
        recomputeAndRender(false);
      };
      window.addEventListener('shanshang:locale-change', onLocaleChange);

      const cameraReady = camera.acquire(tryonStream(null));
      void cameraReady.then(() => {
        if (disposed) return;
        cameraOk = true;
        if (!calibration() && heightCm === null) heightCm = gender === 'female' ? 163 : 173;
        syncControls();
        scheduleNextScan();
      }).catch(error => {
        if (disposed) return;
        cameraFailed = true;
        tuningOpen = true;
        if (heightCm === null) heightCm = gender === 'female' ? 163 : 173;
        statusText.textContent = L(
          `摄像头不可用：${error instanceof Error ? error.message : '请检查权限'}。已自动展开点选身高体重推荐模式。`,
          'Camera unavailable. Opened manual height & weight mode automatically.',
        );
        syncControls();
        recomputeAndRender();
      });

      const onVisibility = () => {
        generation++; poseState = null; frameBuffer = []; clearTimeout(timer); clearTimeout(inferTimer);
        if (document.hidden) {
          cameraOk = false;
          camera.dispose();
        } else if (!disposed && !cameraOk && mode === 'adult') {
          void camera.acquire(tryonStream(null)).then(() => {
            if (disposed) return;
            cameraOk = true;
            scheduleNextScan();
          }).catch(() => {});
        }
      };
      const onPageHide = () => { generation++; poseState = null; frameBuffer = []; cameraOk = false; camera.dispose(); };
      document.addEventListener('visibilitychange', onVisibility);
      window.addEventListener('pagehide', onPageHide);

      void loadSizeCharts().then(data => {
        if (disposed) return;
        charts = data.items;
        rules = data.rules;
        sizingGarments = data.garments;
        // 若门店服饰全部为单一性别成人款，自动对齐默认性别，无需顾客手动切换
        const adultGenders = new Set(sizingGarments.filter(g => g.gender === 'female' || g.gender === 'male').map(g => g.gender));
        if (!userInteracted && adultGenders.size === 1) {
          gender = adultGenders.has('male') ? 'male' : 'female';
          if (!calibration()) heightCm = gender === 'female' ? 163 : 173;
        }
        renderGarmentSelect();
        syncControls();
        recomputeAndRender();
      }).catch(error => {
        if (!disposed) statusText.textContent = error instanceof Error ? error.message : L('尺码表加载失败', 'Failed to load size charts');
      });

      if (!calibration()) heightCm = 163;
      syncShellCopy();
      syncControls();

      return () => {
        disposed = true;
        generation++;
        clearTimeout(timer);
        clearTimeout(inferTimer);
        window.removeEventListener('shanshang:locale-change', onLocaleChange);
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('pagehide', onPageHide);
        camera.dispose();
        worker?.terminate();
        frontProfile = null;
        sideProfile = null;
        frameBuffer = [];
      };
    },
  });
}
