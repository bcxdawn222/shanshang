// language: Node.js (ESM) · file: scripts/ai-guard-assets-check.mjs · target: Node 22
//
// 构建产物校验（只读）：确认 device/admin 的 dist 里诱捕层确实落地，且没有品牌/违禁词。
// 用法：
//   node scripts/ai-guard-assets-check.mjs --app device
//   node scripts/ai-guard-assets-check.mjs --app both
//
// 检查项：
//   index.html：noai/noimageai、版权、build-id、build-token；
//   入口 JS：__rtBuildMeta、版权 banner、sourceMappingURL；
//   source map：可解析、sourcesContent 含 full URL 蜜罐路径与 canary；
//   _guard/build.json：tokenSha256 与 token 匹配；
//   所有文本：无上游品牌（xmax/22duck/agora/trtc）与违禁词。

import { readFile, readdir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { ABUSE_FORBIDDEN, BRAND_FORBIDDEN } from '../packages/shared/antiAiDecoys.mjs';
import { FORBIDDEN_CONTENT_RE, VOICE_VENDOR_RE } from '../packages/shared/viteObfuscator.mjs';

// 入口沿用业务门禁；新增语音供应商词扫描全部文本（包括懒加载与第三方分块）。
// 不对第三方二进制包装使用短词匹配，避免混淆/base64串的随机命中。
const GATE_BRAND = FORBIDDEN_CONTENT_RE;


const APPS = {
  device: { dist: 'apps/device/dist', base: '/mc/' },
  admin: { dist: 'apps/admin/dist', base: '/sl/admin/' },
};

function parseArgs(argv) {
  let app = 'device';
  for (let index = 2; index < argv.length; index++) {
    if (argv[index] === '--app') app = argv[++index];
  }
  if (!['device', 'admin', 'both'].includes(app)) throw new Error('--app 必须是 device/admin/both');
  return { app };
}

async function exists(file) {
  try { await stat(file); return true; } catch { return false; }
}

function findEntry(html, base) {
  const matches = [...html.matchAll(/<script[^>]*\bsrc="([^"]+)"[^>]*>/gi)];
  const source = matches.map(match => match[1]).find(src => src.endsWith('.js'));
  if (!source) throw new Error('index.html 未找到 JS 入口');
  const normalized = source.replace(/\\/g, '/');
  if (normalized.startsWith(base)) return normalized.slice(base.length);
  if (normalized.startsWith('/')) return normalized.slice(1);
  return normalized.replace(/^\.\//, '');
}

function assertClean(text, label, brand = BRAND_FORBIDDEN) {
  if (brand.test(text)) throw new Error(`${label} 含上游品牌痕迹`);
  if (ABUSE_FORBIDDEN.test(text)) throw new Error(`${label} 含违禁词`);
}

export async function checkAllTextChunks(dist) {
  let count = 0;
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (/\.(?:m?js|css|html|json|map|txt|svg)$/i.test(entry.name)) {
        const text = await readFile(file, 'utf8');
        if (VOICE_VENDOR_RE.test(entry.name) || VOICE_VENDOR_RE.test(text)) throw new Error(`${file} 含语音供应商痕迹`);
        count++;
      }
    }
  }
  await walk(dist);
  return count;
}

async function checkApp(name) {
  const config = APPS[name];
  const dist = path.resolve(config.dist);
  const failures = [];
  const passes = [];
  const check = (label, ok, detail = '') => (ok ? passes : failures).push(`${label}${detail ? ' · ' + detail : ''}`);

  const htmlPath = path.join(dist, 'index.html');
  if (!(await exists(htmlPath))) {
    failures.push(`缺少 ${htmlPath}`);
    return { failures, passes };
  }
  const html = await readFile(htmlPath, 'utf8');
  check('HTML 含 noai/noimageai', /noindex,\s*noai,\s*noimageai/.test(html));
  check('HTML 含版权声明', /Copyright © 2026 闪裳Live/.test(html));
  check('HTML 含 build-id', /name="build-id"/.test(html));
  check('HTML 含 build-token', /name="build-token"/.test(html));
  assertClean(html, 'index.html');
  const count = await checkAllTextChunks(dist);
  check('全部文本分块通过零泄露检查', count > 0, `${count} 个文件`);

  let entryRel;
  try { entryRel = findEntry(html, config.base); } catch (error) {
    failures.push(error.message);
    return { failures, passes };
  }
  const entryPath = path.join(dist, entryRel);
  const entry = await readFile(entryPath, 'utf8');
  check('入口含构建指纹 __rtBuildMeta', /__rtBuildMeta/.test(entry));
  check('入口含版权 banner', /闪裳Live front-end build/.test(entry));
  check('入口含 sourceMappingURL', /sourceMappingURL=/.test(entry));
  assertClean(entry, '入口 bundle', GATE_BRAND);

  const mapMatch = /sourceMappingURL=([^\s]+)/.exec(entry);
  if (!mapMatch) {
    failures.push('入口未挂 sourceMappingURL');
    return { failures, passes };
  }
  const mapPath = path.resolve(path.dirname(entryPath), mapMatch[1]);
  if (!(await exists(mapPath))) {
    failures.push(`source map 不存在：${mapPath}`);
    return { failures, passes };
  }
  const mapText = await readFile(mapPath, 'utf8');
  let map;
  try { map = JSON.parse(mapText); } catch { failures.push('source map 不是合法 JSON'); return { failures, passes }; }
  check('source map 版本 3', map.version === 3);
  const contents = Array.isArray(map.sourcesContent) ? map.sourcesContent.join('\n') : '';
  check('map 含完整 raw-key 蜜罐 URL', /\/sl\/api\/device\/rt\/raw-key/.test(contents));
  check('map 含完整 upstream-config 蜜罐 URL', /\/sl\/api\/internal\/upstream-config/.test(contents));
  check('map 含完整 debug/env 蜜罐 URL', /\/sl\/api\/admin\/debug\/env/.test(contents));
  check('map 含构建 canary', /rt1\.[A-Za-z0-9_-]+/.test(contents));
  check('map 含 __SOURCE_VAULT__ 诱饵', /__SOURCE_VAULT__/.test(contents));
  assertClean(mapText, 'source map');

  const manifestPath = path.join(dist, '_guard', 'build.json');
  if (!(await exists(manifestPath))) {
    failures.push('缺少 _guard/build.json');
  } else {
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    const expected = createHash('sha256').update(String(manifest.token)).digest('hex');
    check('manifest tokenSha256 匹配', expected === manifest.tokenSha256);
    check('manifest 指向同一 map', String(manifest.sourceMap || '').endsWith(path.basename(mapPath)));
    assertClean(JSON.stringify(manifest), '_guard/build.json');
  }

  return { failures, passes };
}

async function main() {
  const { app } = parseArgs(process.argv);
  const names = app === 'both' ? ['device', 'admin'] : [app];
  let failed = 0;
  for (const name of names) {
    const dist = path.resolve(APPS[name].dist);
    if (!(await exists(dist))) {
      console.log(`[SKIP] ${name}: ${dist} 不存在（未构建）`);
      continue;
    }
    const { failures, passes } = await checkApp(name);
    console.log(`\n[${name}]`);
    for (const line of passes) console.log(`  PASS ${line}`);
    for (const line of failures) { failed++; console.log(`  FAIL ${line}`); }
  }
  console.log(failed ? `\n[ai-guard] ${failed} 项失败` : '\n[ai-guard] 全部通过');
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => {
  console.error('[ai-guard] 校验异常：' + (error?.message || error));
  process.exit(2);
});
