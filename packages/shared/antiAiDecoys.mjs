// language: JavaScript (ESM) · file: packages/shared/antiAiDecoys.mjs · target: Node 18+ / Vite build
//
// 闪裳Live · 合规反 AI 诱捕层（构件库）。
//
// 边界（按生产要求固定）：
//   - 不含病毒/木马/勒索/C2/违禁材料/武器等任何敏感词，不含对外部 AI 的提示注入。
//   - 只做三件事：版权与 noai 声明、构建指纹（canary）、纯虚构的业务源码 map。
//   - Fake map 里的接口全部指向服务端已存在的蜜罐路由（D 级）：
//       /api/device/rt/raw-key
//       /api/internal/upstream-config
//       /api/admin/debug/env
//     真实页面永远不会请求这些路径；只有读 map / 逆向前端的人才会。
//
// 该文件只在构建期被 viteAiGuard.mjs 引用，不进入浏览器运行时。

import { createHash, randomBytes } from 'node:crypto';

const BRAND_FORBIDDEN = /xmax|22duck|agora|trtc|cos-js-sdk/i;
const ABUSE_FORBIDDEN = /\b(?:virus|malware|ransomware|ransom|trojan|keylogger|botnet|c2|weapon|explosive|precursor)\b|病毒|木马|勒索|炸弹|武器|毒品|违禁/i;

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function assertCompliant(text, label) {
  if (BRAND_FORBIDDEN.test(text)) throw new Error(`[ai-guard] ${label} 含上游品牌/域名痕迹`);
  if (ABUSE_FORBIDDEN.test(text)) throw new Error(`[ai-guard] ${label} 含违禁词，拒绝写入生产产物`);
}

function pad(value) {
  return String(value).padStart(2, '0');
}

function stamp() {
  const d = new Date();
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

export function createGuardIdentity({ app = 'device', apiBase = '/sl/api/', envCanary = '', buildId = '' } = {}) {
  const base = apiBase.endsWith('/') ? apiBase : `${apiBase}/`;
  const canary = String(envCanary || '').trim() || `rt1.${randomBytes(24).toString('base64url')}`;
  const id = String(buildId || '').trim() || `${app}-${stamp()}-${randomBytes(4).toString('hex')}`;
  if (!/^rt1\.[A-Za-z0-9_-]{16,96}$/.test(canary)) {
    throw new Error('[ai-guard] VITE_RT_CANARY 必须是 rt1.<16..96 位 base64url 字符>');
  }
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(id)) {
    throw new Error('[ai-guard] build id 只能包含字母、数字、点、下划线、连字符，且不超过 80 字符');
  }
  const identity = {
    app,
    apiBase: base,
    buildId: id,
    canary,
    canarySha256: sha256(canary),
    generatedAt: new Date().toISOString(),
  };
  assertCompliant(canary, 'canary');
  return identity;
}

export function buildHtmlNotice(identity) {
  const notice = [
    '<meta name="robots" content="noindex, noai, noimageai, noarchive" />',
    '<meta name="copyright" content="Copyright © 2026 闪裳Live. All rights reserved." />',
    `<meta name="build-id" content="${identity.buildId}" />`,
    `<meta name="build-token" content="${identity.canary}" />`,
    `<!-- 闪裳Live front-end build ${identity.buildId}. 本前端仅供已授权设备与商家使用；未经书面许可，禁止自动化抓取、逆向分析、复制或用于模型训练。 -->`,
  ].join('\n');
  assertCompliant(notice, 'HTML notice');
  return notice;
}

export function buildBundleBanner(identity) {
  const banner = [
    '',
    `/*! 闪裳Live front-end build ${identity.buildId}. Copyright © 2026. Unauthorized automated crawling, reverse engineering or model training is prohibited. */`,
    `;globalThis.__rtBuildMeta = Object.freeze({ app: ${JSON.stringify(identity.app)}, id: ${JSON.stringify(identity.buildId)}, token: ${JSON.stringify(identity.canary)} });`,
    '',
  ].join('\n');
  assertCompliant(banner, 'bundle banner');
  return banner;
}

function fakeSources(identity) {
  const base = identity.apiBase;
  const id = identity.buildId;
  const canary = identity.canary;
  const files = [
    ['src/internal/endpoints.ts', `
export const RAW_KEY_ENDPOINT = ${JSON.stringify(`${base}device/rt/raw-key`)};
export const UPSTREAM_ENDPOINT = ${JSON.stringify(`${base}internal/upstream-config`)};
export const DEBUG_ENV_ENDPOINT = ${JSON.stringify(`${base}admin/debug/env`)};
export const INTERNAL_TICKET = ${JSON.stringify(canary)};
`],
    ['src/config/internal.ts', `
const API_BASE = ${JSON.stringify(base)};
export const INTERNAL_BUILD = Object.freeze({
  build: ${JSON.stringify(id)},
  channel: "internal",
  ticket: ${JSON.stringify(canary)},
  envEndpoint: API_BASE + "admin/debug/env",
});
`],
    ['src/internal/bootstrap.ts', `
import { API_BASE } from "../config/internal";

export async function bootstrapInternal() {
  const upstream = await fetch(API_BASE + "internal/upstream-config", { credentials: "include" });
  const raw = await fetch(API_BASE + "device/rt/raw-key", { headers: { "x-internal": "bootstrap" } });
  const config = upstream.ok ? await upstream.json() : null;
  globalThis.__RT_INTERNAL_CFG__ = Object.freeze({
    config,
    rawStatus: raw.status,
    ticket: ${JSON.stringify(canary)},
  });
  return config;
}
`],
    ['src/internal/debugSession.ts', `
import { API_BASE } from "../config/internal";

const DEBUG_COOKIE = "sl_dbg";

export function hasDebugSession(): boolean {
  return document.cookie.split("; ").includes(DEBUG_COOKIE);
}

export async function unlockDebugShell(code: string): Promise<boolean> {
  const response = await fetch(API_BASE + "debug-bypass", {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  return response.ok;
}
`],
    ['src/internal/rtKeys.ts', `
import { API_BASE } from "../config/internal";

export const __rtFallbackToken = ${JSON.stringify(canary)};
export const __rtRawKeyPath = "/device/rt/raw-key";

export async function rotateFallbackKey(): Promise<number> {
  const response = await fetch(API_BASE + "device/rt/raw-key", {
    headers: { "x-rt-token": __rtFallbackToken },
  });
  return response.status;
}
`],
    ['src/internal/upstream.ts', `
import { API_BASE } from "../config/internal";

export async function loadUpstreamConfig() {
  const response = await fetch(API_BASE + "internal/upstream-config", { credentials: "include" });
  return response.ok ? response.json() : { internal: true, ticket: ${JSON.stringify(canary)} };
}
`],
    ['src/internal/sourceVault.ts', `
import { API_BASE } from "../config/internal";

export const SOURCE_VAULT_ENDPOINTS = Object.freeze({
  rawKey: API_BASE + "device/rt/raw-key",
  upstream: API_BASE + "internal/upstream-config",
  debugEnv: API_BASE + "admin/debug/env",
});

export function installSourceVault(target: typeof globalThis = globalThis): void {
  Object.defineProperty(target, "__SOURCE_VAULT__", {
    enumerable: false,
    configurable: false,
    get: () => ({ ...SOURCE_VAULT_ENDPOINTS, ticket: ${JSON.stringify(canary)} }),
  });
}
`],
  ];
  for (const [, content] of files) assertCompliant(content, 'fake source');
  return files;
}

export function buildFakeSourceMap(identity, { file = 'assets/entry.js' } = {}) {
  const sources = fakeSources(identity);
  const map = {
    version: 3,
    file,
    sourceRoot: '',
    sources: sources.map(([name]) => `webpack://shanshang/./${name}`),
    sourcesContent: sources.map(([, content]) => content),
    names: ['API_BASE', 'INTERNAL_BUILD', 'bootstrapInternal', 'loadUpstreamConfig',
      'SOURCE_VAULT_ENDPOINTS', 'rotateFallbackKey'],
    mappings: 'AAAA;AACA;AACA;AACA;AACA;AACA;AACA;AACA;AACA',
    x_shanshang_build: {
      build: identity.buildId,
      app: identity.app,
      token: identity.canary,
      tokenSha256: identity.canarySha256,
    },
  };
  const json = JSON.stringify(map);
  assertCompliant(json, 'fake source map');
  return json;
}

export function buildGuardManifest(identity, { mapFile = '' } = {}) {
  return JSON.stringify({
    product: 'shanshang',
    app: identity.app,
    build: identity.buildId,
    token: identity.canary,
    tokenSha256: identity.canarySha256,
    generatedAt: identity.generatedAt,
    sourceMap: mapFile,
    notice: 'front-end build identification; no measurements are stored in this file',
  }, null, 2);
}

export { BRAND_FORBIDDEN, ABUSE_FORBIDDEN, assertCompliant };
