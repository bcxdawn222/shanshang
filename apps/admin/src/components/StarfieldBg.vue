<template>
  <div ref="host" class="starfield" aria-hidden="true">
    <canvas ref="skyEl" class="sky" />
    <canvas ref="starsEl" class="stars" />
  </div>
</template>

<script setup>
/**
 * 登录页星空背景（Canvas 2D，无依赖）。按景深分层，越远越暗、越冷、越密、动得越少：
 * - sky 画布（静态，只在尺寸变化时画一次，视差用 CSS transform 平移，不重绘）
 *   L0 底色 + 极暗地平线辉光；L1 星云（1/4 分辨率 fBm 域扭曲，冷蓝为主、银心偏暖、品牌洋红只留一丝）；
 *   银河光带 + 尘埃暗带；L2 远星（上万颗暗星，不闪烁）；L5 卡片后方的低亮度光引导 + 暗角 + 噪点
 * - stars 画布（动态）
 *   L3 中星约 300 颗，只有 20% 缓慢呼吸（周期 3~8 秒、±15%）；L4 近亮星十几颗，避开卡片区域，
 *   其中 4 颗带短星芒；流星约 9~18 秒一颗，细而淡
 * 视差比例 远 : 中 : 近 ≈ 0.13 : 0.4 : 1。
 * 性能：星点用预渲染贴图 drawImage（不用 arc + shadowBlur）、DPR 封顶；画面静止时降到 30fps
 * （闪烁很慢看不出差别，卡片的 backdrop-filter 也少重算一半），视差缓动 / 流星期间才跑满帧；
 * 页面隐藏时停帧；prefers-reduced-motion 时只画一帧静态图。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue';

const host = ref(null);
const skyEl = ref(null);
const starsEl = ref(null);

const SEED = 20251101; // 固定种子：每次打开、改窗口大小，星空布局都一样
const MARGIN = 24; // 视差留边（CSS px），画布比视口大一圈，平移时不露边
const PARALLAX = 16; // 近星层的最大位移（CSS px）
const MID_DEPTH = 0.4;
const SKY_DEPTH = 0.13;

// 恒星色温：蓝白 → 白 → 橙，权重偏向白和蓝白，接近肉眼所见
const STAR_COLORS = [
  [[170, 191, 255], 0.14],
  [[202, 215, 255], 0.22],
  [[240, 243, 255], 0.3],
  [[255, 244, 232], 0.18],
  [[255, 222, 180], 0.11],
  [[255, 196, 140], 0.05],
];
const FAR_TINT = [200, 212, 255]; // 远星统一往冷白偏

/** mulberry32：可复现的伪随机 */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** 标准正态分布（Box-Muller） */
function gauss(r) {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
}
function pickColor(r) {
  let x = r();
  for (let i = 0; i < STAR_COLORS.length; i++) if ((x -= STAR_COLORS[i][1]) <= 0) return i;
  return 2;
}
const rgba = ([r, g, b], a) => `rgba(${r},${g},${b},${a})`;
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const smooth = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** value noise（Hermite 插值）+ fBm，用于星云 */
function hash(x, y, s) {
  const n = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453;
  return n - Math.floor(n);
}
function vnoise(x, y, s) {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const fx = x - i;
  const fy = y - j;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const a = hash(i, j, s);
  const b = hash(i + 1, j, s);
  const c = hash(i, j + 1, s);
  const d = hash(i + 1, j + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y, s, oct) {
  let v = 0;
  let a = 0.5;
  for (let o = 0; o < oct; o++) {
    v += a * vnoise(x, y, s);
    x = x * 2.03 + 17.1;
    y = y * 2.03 + 9.2;
    a *= 0.5;
  }
  return v;
}

function blob(ctx, x, y, radius, color, alpha) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
  g.addColorStop(0, rgba(color, alpha));
  g.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = g;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

/**
 * L1 星云：1/4 分辨率逐像素算 fBm 域扭曲（把一层 fBm 当作下一层的坐标偏移，形态更像气体），
 * 阈值让星云成团、其余留暗；沿银河带加强，银心偏暖。返回小画布，由调用方放大叠加。
 */
function paintNebula(W, H, band, r) {
  const NW = Math.min(480, Math.ceil(W / 4));
  const NH = Math.ceil((NW * H) / W);
  const k = W / NW;
  const base = Math.min(W, H);
  const c = document.createElement('canvas');
  c.width = NW;
  c.height = NH;
  const x2 = c.getContext('2d');
  const img = x2.createImageData(NW, NH);
  const cool = [70, 110, 200];
  const rose = [170, 70, 160]; // 品牌洋红，压暗压淡，只在少数区域露一点
  const amber = [210, 150, 95];
  for (let y = 0; y < NH; y++) {
    for (let x = 0; x < NW; x++) {
      const wx = x * k;
      const wy = y * k;
      const px = (wx / base) * 3.2;
      const py = (wy / base) * 3.2;
      const qx = fbm(px, py, 1, 4);
      const qy = fbm(px + 5.2, py + 1.3, 2, 4);
      const n = fbm(px + 3.5 * qx, py + 3.5 * qy, 3, 5);
      const [d, core] = band(wx, wy);
      const inBand = Math.exp(-((d / 1.6) ** 2));
      const m = smooth(0.42, 0.85, n) * (0.15 + 0.85 * inBand) * (0.6 + 0.4 * qy);
      let col = mix(cool, rose, smooth(0.55, 0.75, qx) * 0.45);
      col = mix(col, amber, core * inBand * 0.75);
      const I = m * 0.55;
      const i = (y * NW + x) * 4;
      const dither = r() * 1.5; // 抖动，防止放大后出色带
      img.data[i] = col[0] * I + dither;
      img.data[i + 1] = col[1] * I + dither;
      img.data[i + 2] = col[2] * I + dither;
      img.data[i + 3] = 255;
    }
  }
  x2.putImageData(img, 0, 0);
  return c;
}

/** 静态天空：W/H 已含 MARGIN 留边 */
function paintSky(canvas, W, H, dpr) {
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const r = rng(SEED);
  const area = W * H;
  const base = Math.min(W, H);
  const len = Math.hypot(W, H);

  // 银河几何：斜穿画面，中段（银心）偏右上
  const band = base * 0.16;
  const ang = -0.5;
  const ux = Math.cos(ang);
  const uy = Math.sin(ang);
  const cx = W * 0.55;
  const cy = H * 0.45;
  const shift = len * 0.08;
  const at = (t, d) => [cx + ux * t - uy * d, cy + uy * t + ux * d];
  /** 某点到银河中线的距离（以 band 为单位）和银心权重 */
  const bandOf = (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    const t = dx * ux + dy * uy;
    return [(-dx * uy + dy * ux) / band, Math.exp(-(((t - shift) / (len * 0.22)) ** 2))];
  };

  // L0 底色：不用纯黑；底部留一层极暗的地平线辉光
  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#05070d');
  sky.addColorStop(0.6, '#070b17');
  sky.addColorStop(1, '#0b0d1c');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);
  const horizon = ctx.createLinearGradient(0, H, 0, H * 0.86);
  horizon.addColorStop(0, 'rgba(90,70,140,0.12)');
  horizon.addColorStop(1, 'rgba(90,70,140,0)');
  ctx.fillStyle = horizon;
  ctx.fillRect(0, H * 0.86, W, H * 0.14);

  // L1 星云：screen 叠加，放大时高质量插值
  ctx.globalCompositeOperation = 'screen';
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(paintNebula(W, H, bandOf, r), 0, 0, W, H);

  // 银河光带：大量低透明度柔光叠出整体亮度，银心更亮更暖、两端偏蓝
  ctx.globalCompositeOperation = 'lighter';
  const glowN = Math.min(1400, Math.round(area / 1700));
  for (let i = 0; i < glowN; i++) {
    const t = (r() - 0.5) * len;
    const core = Math.exp(-((t / (len * 0.22)) ** 2));
    const [x, y] = at(t + shift, gauss(r) * band * (0.45 + core * 0.25));
    const color = mix([130, 150, 255], [255, 214, 170], Math.min(1, core * 0.8 + r() * 0.2));
    blob(ctx, x, y, band * (0.25 + r() * 0.6), color, (0.005 + 0.018 * core) * (0.6 + r() * 0.8));
  }

  // L2 远星：小、暗、偏冷白，银河带里密集成“星云团”，全天稀疏均匀
  const dot = (x, y, bright) => {
    const s = 0.5 + r() * r() * 0.9;
    ctx.globalAlpha = (0.2 + r() * r() * 0.35) * bright;
    ctx.fillStyle = rgba(mix(STAR_COLORS[pickColor(r)][0], FAR_TINT, 0.5), 1);
    ctx.fillRect(x, y, s, s);
  };
  const bandN = Math.round(area / 130);
  for (let i = 0; i < bandN; i++) {
    const t = (r() - 0.5) * len;
    const [x, y] = at(t + shift, gauss(r) * band * 0.5);
    dot(x, y, 0.7 + 0.5 * Math.exp(-((t / (len * 0.22)) ** 2)));
  }
  const fieldN = Math.round(area / 850);
  for (let i = 0; i < fieldN; i++) dot(r() * W, r() * H, 1);
  ctx.globalAlpha = 1;

  // 尘埃带：沿银河中线弯曲的暗带，把光带“撕开”
  ctx.globalCompositeOperation = 'source-over';
  for (let i = 0; i < 260; i++) {
    const t = (r() - 0.5) * len * 0.85;
    const d = (gauss(r) * 0.16 + 0.06 + 0.12 * Math.sin((t / len) * 9)) * band;
    const [x, y] = at(t + shift, d);
    blob(ctx, x, y, band * (0.06 + r() * 0.2), [4, 5, 11], 0.1 + r() * 0.18);
  }

  // L5 光引导：卡片正后方一团很淡的冷光，配合暗角把视线收到中间
  ctx.globalCompositeOperation = 'lighter';
  blob(ctx, W / 2, H / 2, base * 0.75, [120, 140, 255], 0.08);
  ctx.globalCompositeOperation = 'source-over';
  const v = ctx.createRadialGradient(W / 2, H / 2, base * 0.3, W / 2, H / 2, len * 0.62);
  v.addColorStop(0, 'rgba(2,3,6,0)');
  v.addColorStop(1, 'rgba(2,3,6,0.6)');
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);

  // 噪点：深色渐变在 8bit 下会出色带，平铺一张小噪点图打散
  const tile = document.createElement('canvas');
  tile.width = tile.height = 128;
  const tctx = tile.getContext('2d');
  const img = tctx.createImageData(128, 128);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = r() * 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = n;
    img.data[i + 3] = 255;
  }
  tctx.putImageData(img, 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0); // 噪点按设备像素铺，颗粒最细
  ctx.globalAlpha = 0.025;
  ctx.fillStyle = ctx.createPattern(tile, 'repeat');
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.globalAlpha = 1;
}

/** 亮星贴图：白核 + 色温光晕；spike 为少数近亮星加短十字星芒（相机拍星空的观感） */
function makeSprite(color, spike) {
  const S = 64;
  const h = S / 2;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(h, h, 0, h, h, h);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.08, rgba(color, 0.9));
  g.addColorStop(0.2, rgba(color, 0.22));
  g.addColorStop(0.5, rgba(color, 0.04));
  g.addColorStop(1, rgba(color, 0));
  x.fillStyle = g;
  x.fillRect(0, 0, S, S);
  if (spike) {
    x.globalCompositeOperation = 'lighter';
    for (const vertical of [false, true]) {
      const l = vertical ? x.createLinearGradient(0, 0, 0, S) : x.createLinearGradient(0, 0, S, 0);
      l.addColorStop(0, rgba(color, 0));
      l.addColorStop(0.5, rgba(color, 0.3));
      l.addColorStop(1, rgba(color, 0));
      x.fillStyle = l;
      if (vertical) x.fillRect(h - 0.5, 0, 1, S);
      else x.fillRect(0, h - 0.5, S, 1);
    }
  }
  return c;
}

let ctx = null;
let w = 0;
let h = 0;
let lastDpr = 0;
let stars = [];
let sprites = null;
let meteors = [];
let nextMeteor = 0;
let raf = 0;
let last = 0;
let lastDraw = 0;
let skyTransform = '';
let px = 0; // 视差当前值（-1~1），缓动追向 tx/ty
let py = 0;
let tx = 0;
let ty = 0;
let reduced = false;
let resizeTimer = 0;
let ro = null;
let mq = null;

function makeStars() {
  const r = rng(SEED + 1);
  const area = w * h;
  const pos = (avoidCard) => {
    let x;
    let y;
    let n = 0;
    do {
      x = r() * (w + MARGIN * 2) - MARGIN;
      y = r() * (h + MARGIN * 2) - MARGIN;
      // 近亮星不放在卡片后面：被模糊后只剩一团光斑，还会抢卡片的视觉重心
    } while (avoidCard && Math.abs(x - w / 2) < 250 && Math.abs(y - h / 2) < 270 && ++n < 30);
    return [x, y];
  };
  stars = [];

  // L3 中星：幂律亮度，绝大多数暗；只有 20% 缓慢呼吸
  const midN = Math.min(300, Math.round(area / 4500));
  for (let i = 0; i < midN; i++) {
    const m = r() ** 3;
    const [x, y] = pos(false);
    stars.push({
      x,
      y,
      z: MID_DEPTH,
      size: 8 + m * 7,
      alpha: 0.45 + m * 0.35,
      c: pickColor(r),
      amp: r() < 0.2 ? 0.15 : 0,
      f: (Math.PI * 2) / (3 + r() * 5),
      p: r() * Math.PI * 2,
      spike: false,
    });
  }

  // L4 近亮星：少、亮、带光晕，统一轻微闪烁；最亮的 4 颗加短星芒
  const nearN = Math.max(12, Math.min(24, Math.round(area / 60000)));
  const near = [];
  for (let i = 0; i < nearN; i++) {
    const m = r();
    const [x, y] = pos(true);
    near.push({
      x,
      y,
      z: 1,
      size: 18 + m * 10,
      alpha: 0.8 + m * 0.2,
      c: pickColor(r),
      amp: 0.1,
      f: (Math.PI * 2) / (4 + r() * 5),
      p: r() * Math.PI * 2,
      spike: false,
    });
  }
  near
    .sort((a, b) => b.size - a.size)
    .slice(0, 4)
    .forEach((s) => {
      s.spike = true;
      s.size = 28 + r() * 6;
      s.alpha = 1;
    });
  stars.push(...near);
}

function spawnMeteor(t) {
  const a = Math.PI * (0.76 + Math.random() * 0.1); // 往左下方划
  meteors.push({
    x: w * (0.3 + Math.random() * 0.8),
    y: h * (-0.05 + Math.random() * 0.35),
    dx: Math.cos(a),
    dy: Math.sin(a),
    speed: 650 + Math.random() * 400,
    len: 100 + Math.random() * 80,
    born: t,
    life: 0.6 + Math.random() * 0.25,
  });
  nextMeteor = t + 9 + Math.random() * 9;
}

function render(t, dt) {
  px += (tx - px) * Math.min(1, dt * 3);
  py += (ty - py) * Math.min(1, dt * 3);
  const st = `translate3d(${(-px * PARALLAX * SKY_DEPTH).toFixed(2)}px, ${(-py * PARALLAX * SKY_DEPTH).toFixed(2)}px, 0)`;
  if (st !== skyTransform) skyEl.value.style.transform = skyTransform = st;

  ctx.clearRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'lighter';
  for (const s of stars) {
    // 主频 + 一个弱的高次谐波，呼吸不呆板
    const flicker = reduced || !s.amp ? 0 : s.amp * (Math.sin(t * s.f + s.p) + 0.3 * Math.sin(t * s.f * 2.7 + s.p * 1.3));
    ctx.globalAlpha = Math.min(1, s.alpha * (1 + flicker));
    const d = s.size;
    ctx.drawImage(sprites[s.spike ? 1 : 0][s.c], s.x - px * PARALLAX * s.z - d / 2, s.y - py * PARALLAX * s.z - d / 2, d, d);
  }

  if (!reduced) {
    if (t >= nextMeteor) spawnMeteor(t);
    meteors = meteors.filter((m) => t - m.born < m.life);
    ctx.lineCap = 'round';
    ctx.lineWidth = 1;
    for (const m of meteors) {
      const age = t - m.born;
      const fade = Math.sin((Math.PI * age) / m.life); // 渐入渐出
      const hx = m.x + m.dx * m.speed * age;
      const hy = m.y + m.dy * m.speed * age;
      const ex = hx - m.dx * m.len * fade;
      const ey = hy - m.dy * m.len * fade;
      const g = ctx.createLinearGradient(hx, hy, ex, ey);
      g.addColorStop(0, `rgba(255,255,255,${0.75 * fade})`);
      g.addColorStop(0.3, `rgba(200,215,255,${0.25 * fade})`);
      g.addColorStop(1, 'rgba(200,215,255,0)');
      ctx.globalAlpha = 1;
      ctx.strokeStyle = g;
      ctx.beginPath();
      ctx.moveTo(hx, hy);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      ctx.globalAlpha = fade * 0.8;
      ctx.drawImage(sprites[0][2], hx - 5, hy - 5, 10, 10);
    }
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

function frame(now) {
  raf = requestAnimationFrame(frame);
  // 静止时 30fps：闪烁周期 3 秒以上看不出差别，卡片 backdrop-filter 的重算也少一半
  const busy = Math.abs(tx - px) + Math.abs(ty - py) > 0.002 || meteors.length > 0;
  if (!busy && now - lastDraw < 33) return;
  const dt = Math.min(0.05, (now - last) / 1000);
  last = lastDraw = now;
  render(now / 1000, dt);
}

function start() {
  if (raf || reduced || document.hidden || !ctx) return;
  last = performance.now();
  nextMeteor = last / 1000 + 4 + Math.random() * 4;
  raf = requestAnimationFrame(frame);
}
function stop() {
  cancelAnimationFrame(raf);
  raf = 0;
}

function layout() {
  const rect = host.value?.getBoundingClientRect();
  if (!rect || !rect.width || !rect.height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (ctx && rect.width === w && rect.height === h && dpr === lastDpr) return;
  w = rect.width;
  h = rect.height;
  lastDpr = dpr;
  const c = starsEl.value;
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  ctx = c.getContext('2d');
  if (!ctx) return; // 拿不到 2D 上下文：留着容器的 CSS 底色
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // 天空层是柔光为主，1.5 倍足够清晰，4K 屏上能省一半填充
  paintSky(skyEl.value, w + MARGIN * 2, h + MARGIN * 2, Math.min(dpr, 1.5));
  makeStars();
  if (reduced) render(0, 0);
  else start();
}

function onResize() {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(layout, 150);
}
function onPointer(e) {
  if (!w || !h) return;
  tx = (e.clientX / w) * 2 - 1;
  ty = (e.clientY / h) * 2 - 1;
}
function onVisibility() {
  if (document.hidden) stop();
  else start();
}
function onMotionPref() {
  reduced = mq.matches;
  px = py = tx = ty = 0;
  meteors = [];
  if (reduced) {
    stop();
    if (ctx) render(0, 0);
  } else start();
}

onMounted(() => {
  sprites = [false, true].map((spike) => STAR_COLORS.map(([c]) => makeSprite(c, spike)));
  mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  reduced = mq.matches;
  mq.addEventListener('change', onMotionPref);
  layout();
  ro = new ResizeObserver(onResize);
  ro.observe(host.value);
  window.addEventListener('pointermove', onPointer, { passive: true });
  document.addEventListener('visibilitychange', onVisibility);
});

onBeforeUnmount(() => {
  stop();
  clearTimeout(resizeTimer);
  ro?.disconnect();
  mq?.removeEventListener('change', onMotionPref);
  window.removeEventListener('pointermove', onPointer);
  document.removeEventListener('visibilitychange', onVisibility);
});
</script>

<style scoped>
.starfield {
  position: fixed;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}
.sky {
  position: absolute;
  left: -24px; /* = MARGIN */
  top: -24px;
  will-change: transform;
}
.stars {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
</style>
