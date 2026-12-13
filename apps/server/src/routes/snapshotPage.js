import { createHash } from 'node:crypto';
import { MIME_BY_EXT } from '../lib/images.js';
import { VALID_SQL, imageAvailable, redeemUrl, snapshotStatus } from '../lib/snapshots.js';
import { snapshotCoupon } from '../merchandising/coupons.ts';

const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;
const SCAN_SCRIPT = `
function recordScan() {
  if (document.visibilityState !== 'visible') return;
  document.removeEventListener('visibilitychange', recordScan);
  fetch(location.pathname.replace(/\\/$/, '') + '/scan', { method: 'POST', keepalive: true, credentials: 'omit' })
    .catch(error => console.warn('扫码记录未发送', error));
}
document.addEventListener('visibilitychange', recordScan);
recordScan();
`;
const SCAN_HASH = createHash('sha256').update(SCAN_SCRIPT).digest('base64');

/** HTML 转义：页面里的所有动态内容都要过这里 */
export function escapeHtml(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

// 有效期按北京时间显示
const fmtTime = (ms) =>
  new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ms));

// 深色星空主题：纯 CSS 径向渐变，不加载外部图片/字体；不用 :has()、gap 等新特性做关键布局（兼容微信内置浏览器）
// 配色对比度（WCAG AA）：正文 #e8ecff、次要 #a3acd0 在卡片底上均大于 7:1；主色按钮 #7c8cff 配深色字约 6.5:1
const STYLE = `
*{box-sizing:border-box}
html{background:#070a1a}
body{margin:0;min-height:100vh;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;font-size:15px;line-height:1.6;color:#e8ecff;-webkit-text-size-adjust:100%;
background-color:#070a1a;background-repeat:no-repeat;
background-image:radial-gradient(ellipse 80% 45% at 10% 0%,rgba(108,140,255,.30),rgba(108,140,255,0) 70%),radial-gradient(ellipse 70% 40% at 100% 35%,rgba(255,79,216,.14),rgba(255,79,216,0) 70%),radial-gradient(ellipse 90% 50% at 50% 105%,rgba(64,90,200,.24),rgba(64,90,200,0) 70%)}
body:before{content:"";position:fixed;left:0;top:0;right:0;bottom:0;pointer-events:none;opacity:.55;
background-image:radial-gradient(1px 1px at 20px 30px,#fff,rgba(255,255,255,0)),radial-gradient(1px 1px at 90px 120px,#cfd6ff,rgba(255,255,255,0)),radial-gradient(1.5px 1.5px at 160px 60px,#fff,rgba(255,255,255,0)),radial-gradient(1px 1px at 230px 170px,#e6c8ff,rgba(255,255,255,0)),radial-gradient(1px 1px at 60px 200px,#fff,rgba(255,255,255,0));
background-size:260px 240px;background-repeat:repeat}
main{position:relative;max-width:480px;margin:0 auto;padding:16px 16px 24px;padding-bottom:calc(24px + env(safe-area-inset-bottom))}
.card{background:rgba(18,23,53,.88);border:1px solid rgba(154,166,255,.18);border-radius:20px;padding:16px;box-shadow:0 12px 40px rgba(0,0,0,.45)}
.photo{display:flex;align-items:center;justify-content:center;margin:0 0 8px;border-radius:14px;overflow:hidden;background:#0d1130;min-height:320px}
.photo img{display:block;width:100%;height:auto}
.tip{text-align:center;color:#a3acd0;font-size:13px;margin:8px 0 0}
.head{display:flex;align-items:center;justify-content:space-between;margin-top:16px}
.head:first-child{margin-top:0}
h1{font-size:20px;line-height:1.4;margin:0;font-weight:600;color:#fff;word-break:break-all}
.badge{flex:none;margin-left:12px;font-size:12px;line-height:20px;padding:2px 10px;border-radius:999px;border:1px solid rgba(154,166,255,.55);color:#9aa6ff;white-space:nowrap}
.badge.off{border-color:rgba(163,172,208,.4);color:#a3acd0}
.code-box{margin:16px 0 0;padding:14px 12px;border-radius:14px;background:rgba(124,140,255,.12);border:1px dashed rgba(154,166,255,.45);text-align:center}
.code-label{font-size:13px;color:#a3acd0}
.code-id{font-size:11px;color:#a3acd0;margin:2px 0 0;font-variant-numeric:tabular-nums}
.code{font-size:32px;line-height:1.3;font-weight:700;color:#fff;font-family:"SF Mono",Menlo,Consolas,monospace;word-break:break-all}
.code-num{letter-spacing:6px}
.code.used{color:#a3acd0}
.code.used .code-num{text-decoration:line-through}
.code-suffix{font-size:15px;font-weight:600;letter-spacing:0;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
.rows{margin:16px 0 0}
.row{display:flex;justify-content:space-between;align-items:flex-start;padding:10px 0;border-top:1px solid rgba(154,166,255,.14);font-size:15px}
.row .k{flex:none;color:#a3acd0;margin-right:16px}
.row .v{text-align:right;word-break:break-all}
.row.muted{font-size:13px;color:#a3acd0;justify-content:center}
.state{text-align:center;padding:32px 8px 16px}
.state-icon{position:relative;width:56px;height:56px;margin:0 auto 16px;border-radius:50%;border:2px solid rgba(154,166,255,.5)}
.state-icon:after{content:"";position:absolute;left:50%;top:50%;width:22px;height:2px;margin:-1px 0 0 -11px;border-radius:2px;background:#9aa6ff}
.state-icon.wait{border-color:rgba(154,166,255,.25);border-top-color:#9aa6ff;animation:spin 1.1s linear infinite}
.state-icon.wait:after{display:none}
.state h2{font-size:20px;line-height:1.4;margin:0 0 8px;color:#fff;font-weight:600}
.state p{margin:0;color:#a3acd0;font-size:14px}
.btn{display:block;width:100%;min-height:44px;padding:12px 16px;border-radius:12px;font-size:15px;line-height:20px;font-weight:600;text-align:center;text-decoration:none;-webkit-tap-highlight-color:rgba(0,0,0,0)}
.btn-primary{background:#7c8cff;color:#0a0d22;margin-top:16px}
.btn-ghost{background:transparent;color:#9aa6ff;border:1px solid rgba(154,166,255,.5)}
footer{margin:24px 0 8px;text-align:center}
footer p{margin:0 0 8px;font-size:12px;color:#a3acd0}
@keyframes spin{to{transform:rotate(360deg)}}
@media (min-width:600px){main{padding-top:48px}}
@media (prefers-reduced-motion:reduce){*,*:before,*:after{animation:none!important;transition:none!important}}
`;

/** 状态块：图标 + 中文标题 + 一句说明 */
const stateBlock = (title, desc, icon = '') =>
  `<div class="state"><div class="state-icon${icon ? ` ${icon}` : ''}" aria-hidden="true"></div><h2>${title}</h2><p>${desc}</p></div>`;

/** 卡片头：品牌名 + 状态徽标 */
const head = (brand, badge, off = false) =>
  `<div class="head"><h1>${brand}</h1>${badge ? `<span class="badge${off ? ' off' : ''}">${badge}</span>` : ''}</div>`;

function page(title, body, countScan = false) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body><main>${body}</main>${countScan ? `<script>${SCAN_SCRIPT}</script>` : ''}</body>
</html>`;
}

/** 公共响应头：禁止收录、禁止缓存、不外泄带令牌的 Referer、页面只加载本站图片和内联样式 */
function htmlHeaders(reply) {
  reply
    .header('X-Robots-Tag', 'noindex, nofollow')
    .header('Cache-Control', 'no-store')
    .header('Referrer-Policy', 'no-referrer')
    .header('Content-Security-Policy', `default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'sha256-${SCAN_HASH}'; connect-src 'self'; base-uri 'none'; form-action 'none'`)
    .type('text/html; charset=utf-8');
}

/**
 * 快照公开页（Phase 5 §3）：不挂 /api 前缀，nginx 把 /sl/s/ 代理到服务端 /s/。
 * 只凭令牌访问；过期、作废显示“已过期”，未知令牌 404。
 */
export default async function snapshotPageRoutes(app, { ctx }) {
  const { db, config, now, storage } = ctx;
  const recordScan = db.prepare(`UPDATE snapshot AS s SET first_scanned_at = @now
    WHERE s.token = @token AND s.first_scanned_at IS NULL AND ${VALID_SQL}`);

  const load = (token) =>
    TOKEN_RE.test(token)
      ? db
          .prepare(
            `SELECT s.*, g.title AS garment_title, g.discount_text, g.shop_location AS garment_location,
                    m.brand_name, m.shop_location AS merchant_location
               FROM snapshot s
               JOIN garment g ON g.id = s.garment_id
               JOIN merchant m ON m.account_id = s.merchant_id
              WHERE s.token = ?`,
          )
          .get(token)
      : null;

  app.get('/s/:token', async (request, reply) => {
    htmlHeaders(reply);
    const row = load(request.params.token);
    if (!row) {
      return reply
        .code(404)
        .send(page('链接无效', `<div class="card">${stateBlock('链接无效或不存在', '请确认二维码或链接是否完整，或向店员重新获取')}</div>`));
    }
    const t = now();
    const status = snapshotStatus(row, t);
    const brand = escapeHtml(row.brand_name);
    const footer = `<footer><p>以下入口仅供店员使用</p><a class="btn btn-ghost" href="${escapeHtml(redeemUrl(config, request, row.token))}">商家核销</a></footer>`;

    if (status === 'expired') {
      return reply.send(
        page('已过期', `<div class="card">${head(brand, '已失效', true)}${stateBlock('已过期', '试穿照片和优惠已失效')}</div>`),
      );
    }
    if (status === 'pending') {
      // href="" 即重新加载当前页，不需要脚本
      return reply.send(
        page(
          '照片生成中',
          `<div class="card">${head(brand, '生成中')}${stateBlock('照片生成中', '照片正在上传，通常几秒内完成，请稍后刷新', 'wait')}<a class="btn btn-primary" href="">刷新页面</a></div>${footer}`,
        ),
      );
    }

    const location = row.garment_location || row.merchant_location;
    const row2 = (k, v) => `<div class="row"><span class="k">${k}</span><span class="v">${v}</span></div>`;
    const lines = [
      ...(() => {
        const coupon = snapshotCoupon(db, row.id);
        return coupon ? [row2('优惠券', escapeHtml(coupon.name)), row2('优惠规则', escapeHtml(coupon.rule)),
          row2('优惠券有效期', escapeHtml(fmtTime(coupon.expiresAt))),
          row2('适用时段（北京时间）', escapeHtml(`${coupon.weekdays.map(d => '一二三四五六日'[d - 1]).join('、')} / ${String(Math.floor(coupon.startMinute / 60)).padStart(2, '0')}:${String(coupon.startMinute % 60).padStart(2, '0')}–${String(Math.floor(coupon.endMinute / 60)).padStart(2, '0')}:${String(coupon.endMinute % 60).padStart(2, '0')}`))] : [];
      })(),
      row2('商品', escapeHtml(row.garment_title)),
      row.discount_text ? row2('优惠', escapeHtml(row.discount_text)) : '',
      location ? row2('店铺位置', escapeHtml(location)) : '',
      `<div class="row muted">有效期至 ${escapeHtml(fmtTime(row.expires_at))}</div>`,
    ].join('');
    const redeemed = status === 'redeemed';
    const codeBlock = `<div class="code-box"><div class="code-label">核销码</div>
      <div class="code${redeemed ? ' used' : ''}"><span class="code-num">${escapeHtml(row.code)}</span>${redeemed ? '<span class="code-suffix">（已核销）</span>' : ''}</div>
      <p class="code-id">编号 #${row.id}</p><p class="tip">${redeemed ? '优惠已使用，感谢光临' : '到店出示核销码即可享受优惠'}</p></div>`;
    // 图片用相对路径：/s/<token> 与 /sl/s/<token> 下都能解析到同目录的 image；
    // 图片尺寸未知，用容器 min-height 预留空间减少加载跳动，图片按原比例显示
    const img = imageAvailable(row, t)
      ? `<div class="photo"><img src="${escapeHtml(encodeURIComponent(row.token))}/image" alt="试穿照片"></div><p class="tip">长按保存图片</p>`
      : '';
    return reply.send(
      page(
        `${row.brand_name} · 试穿照片`,
        `<div class="card">${img}${head(brand, redeemed ? '已核销' : '有效', redeemed)}${codeBlock}<div class="rows">${lines}</div></div>${footer}`,
        !redeemed && row.first_scanned_at === null,
      ),
    );
  });

  app.post('/s/:token/scan', async (request, reply) => {
    const { token } = request.params;
    if (TOKEN_RE.test(token)) recordScan.run({ now: now(), token });
    return reply.code(204).header('Cache-Control', 'no-store').send();
  });

  app.get('/s/:token/image', async (request, reply) => {
    const row = load(request.params.token);
    const notFound = () =>
      reply
        .code(404)
        .header('Cache-Control', 'no-store')
        .send({ error: { code: 'SNAPSHOT_NOT_FOUND', message: '图片不存在或已过期' } });
    if (!row || !imageAvailable(row, now())) return notFound();
    const size = await storage.size(row.image_key);
    if (size == null) return notFound();
    reply
      .header('Cache-Control', 'private, max-age=3600')
      .header('X-Robots-Tag', 'noindex, nofollow')
      .header('Content-Length', size)
      .type(MIME_BY_EXT[row.image_key.split('.').pop()]);
    return reply.send(storage.open(row.image_key));
  });
}
