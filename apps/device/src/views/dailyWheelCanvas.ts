import type { DailyOutfit } from './dailyOutfit';

const iconUrls = import.meta.glob<string>('../assets/reference-ui/zodiac-*.svg', {
  eager: true, query: '?url', import: 'default',
});

const COLORS = ['#e4edf8', '#f2e5eb', '#e0eee7', '#e9e5f4', '#f6ebd9', '#e0eff0'];

/** 圆形几何只缓存一次；旋转时不重复排版文字。 */
export function dailyWheelCanvas(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')!;
  const disk = document.createElement('canvas');
  const frame = document.createElement('canvas');
  const images = new Map<string, HTMLImageElement>();
  let size = 0, cells: DailyOutfit[] = [], rotation = 0, disposed = false, ready = false;
  const urls = Object.values(iconUrls);
  const loaded = Promise.allSettled(urls.map(async url => {
    const image = new Image();
    image.src = url;
    await image.decode();
    images.set(url, image);
  })).then(() => { ready = true; });
  function rebuild(next: DailyOutfit[]) {
    cells = next;
    const width = canvas.getBoundingClientRect().width;
    if (!width || disposed || !ready) return;
    size = Math.min(1152, Math.round(width * Math.min(devicePixelRatio || 1, 1.5)));
    for (const surface of [canvas, disk, frame]) surface.width = surface.height = size;
    const c = disk.getContext('2d')!, f = frame.getContext('2d')!;
    const r = size / 2, step = Math.PI * 2 / cells.length;
    c.translate(r, r);
    cells.forEach((cell, index) => {
      c.beginPath(); c.moveTo(0, 0);
      c.arc(0, 0, r * .91, -Math.PI / 2 + index * step, -Math.PI / 2 + (index + 1) * step);
      c.closePath(); c.fillStyle = COLORS[index % COLORS.length]; c.fill();
      c.strokeStyle = '#ffffff'; c.lineWidth = size * .003; c.stroke();
      const angle = -Math.PI / 2 + (index + .5) * step;
      c.save();
      c.translate(Math.cos(angle) * r * .65, Math.sin(angle) * r * .65);
      const icon = images.get(iconUrls[`../assets/reference-ui/zodiac-${cell.key}.svg`]);
      if (icon) c.drawImage(icon, -size * .025, -r * .17, size * .05, size * .05);
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillStyle = '#25262a';
      c.font = `600 ${Math.round(size * (width < 600 ? .034 : .025))}px 'Microsoft YaHei',sans-serif`;
      c.fillText(cell.label.replace('座', ''), 0, 0, r * .24);
      if (width >= 600) {
        c.font = `400 ${Math.round(size * .016)}px 'Microsoft YaHei',sans-serif`;
        cell.advice.split('，').forEach((line, j) => c.fillText(line, 0, r * (.065 + j * .05), r * .23));
      }
      c.restore();
    });
    f.beginPath(); f.arc(r, r, r * .94, 0, Math.PI * 2);
    f.strokeStyle = '#ffffff'; f.lineWidth = size * .026;
    f.shadowColor = '#00000038'; f.shadowBlur = size * .018; f.shadowOffsetY = size * .008; f.stroke();
    f.shadowColor = 'transparent';
    f.beginPath(); f.arc(r, r, r * .14, 0, Math.PI * 2);
    f.fillStyle = '#ffffff'; f.fill(); f.strokeStyle = '#d5d9e0'; f.lineWidth = size * .003; f.stroke();
    f.beginPath(); f.moveTo(r - size * .025, size * .015);
    f.lineTo(r + size * .025, size * .015); f.lineTo(r, size * .1); f.closePath();
    f.fillStyle = '#303c4c'; f.fill();
  }
  function draw(next: number) {
    rotation = next;
    if (!size || disposed) return;
    ctx.clearRect(0, 0, size, size);
    ctx.save(); ctx.translate(size / 2, size / 2); ctx.rotate(rotation);
    ctx.drawImage(disk, -size / 2, -size / 2); ctx.restore();
    ctx.drawImage(frame, 0, 0);
  }
  void loaded.then(() => { rebuild(cells); draw(rotation); }).catch(() => {
    if (!disposed) canvas.setAttribute('aria-label', '轮盘图片加载失败，请返回后重试');
  });
  return { rebuild, draw, dispose: () => { disposed = true; } };
}
