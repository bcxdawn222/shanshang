const IDENTIFIER_RENAMES = [
  ['XmaxRealtimeDualVideoView', 'RtDualVideoView'],
  ['XmaxRealtimeVideoView', 'RtVideoView'],
  ['XmaxNonRealtimeManager', 'RtNonRealtimeManager'],
  ['XmaxRealtimeManager', 'RtManager'],
  ['XmaxRemoteAudioProcessor', 'RtRemoteAudioProcessor'],
  ['XmaxExternalAudioProcessor', 'RtExternalAudioProcessor'],
  ['XmaxConfiguration', 'RtConfiguration'],
  ['XmaxEnvironment', 'RtEnvironment'],
  ['XmaxLoggerOption', 'RtLoggerOption'],
  ['XmaxErrorCode', 'RtErrorCode'],
  ['XmaxClient', 'RtClient'],
  ['XmaxLogger', 'RtLogger'],
  ['XmaxError', 'RtError'],
  ['XMAX_SDK_VERSION', 'RT_CORE_VER'],
  ['XmaxSDK', 'RtCore'],
  ['xmax-remote-audio', 'rt-remote-audio'],
  ['xmax-external-audio', 'rt-external-audio'],
];

const RUNTIME_HELPERS = `
const __rtDeviceAuth = () => {
  try {
    if (typeof globalThis !== "undefined" && typeof globalThis.__shanshangDeviceToken === "string" && globalThis.__shanshangDeviceToken) {
      return { Authorization: "Bearer " + globalThis.__shanshangDeviceToken };
    }
    const v = JSON.parse(localStorage.getItem("shanshang.device") || "null");
    return v && typeof v.token === "string" && v.token ? { Authorization: "Bearer " + v.token } : {};
  } catch { return {}; }
};
const __rtProxyBase = () => {
  const base = (typeof import.meta !== "undefined" && import.meta.env && import.meta.env.VITE_DEVICE_API_BASE) || "/sl/api/";
  const origin = typeof location !== "undefined" && location.origin && location.origin !== "null" ? location.origin : "http://127.0.0.1";
  return new URL(base + "device/rt", origin).href.replace(/\\/+$/, "");
};
const __rtEncRef = (value) => {
  if (typeof value !== "string" || !value || value.startsWith("rtref1:")) return value;
  const mask = [83, 104, 97, 110, 57, 122, 45, 76, 105, 118, 101, 33, 145, 71, 195, 42];
  const bytes = new TextEncoder().encode(value);
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) out[i] = bytes[i] ^ mask[i % mask.length] ^ ((i * 31) & 255);
  let bin = "";
  for (let i = 0; i < out.length; i += 1) bin += String.fromCharCode(out[i]);
  return "rtref1:" + btoa(bin).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
};
`;

function replaceAllBrandSymbols(code) {
  let out = code;
  for (const [from, to] of IDENTIFIER_RENAMES) {
    out = out.split(from).join(to);
  }
  return out;
}

function replaceOrThrow(code, pattern, replacement, label) {
  const next = code.replace(pattern, replacement);
  if (next === code) {
    throw new Error(`[viteRtStealth] 未命中预期补丁点：${label}`);
  }
  return next;
}

/**
 * Vite 构建/开发期实时引擎隐匿与同源代理插件（不修改 node_modules 源文件）：
 * 1. 将上游实时引擎 API 地址全部改写为本站同源代理 `/sl/api/device/rt`（开发期 `/api/device/rt`），
 *    从产物与网络请求中彻底消除上游域名；
 * 2. 将 `X-Api-Key` / `X-SDK-Version` 请求头改写为站内中性头 `X-Rt-Token` / `X-Rt-Client`；
 * 3. 在 `/client-event/relay` 上报前自动编码 `ref_image_path`，不向抓包暴露第三方对象存储地址；
 * 4. 清洗 SDK 内部全部品牌类名、日志前缀、错误提示与注释。
 */
export function rtStealthPlugin() {
  let canary = process.env.VITE_RT_CANARY || '';
  return {
    name: 'shanshang-rt-stealth',
    enforce: 'pre',
    configResolved(config) {
      canary = config.env.VITE_RT_CANARY || canary;
    },
    transform(code, id) {
      const normalized = String(id).replaceAll('\\', '/').split('?')[0];

      // 1. 业务侧调用点：同步改名以匹配构建后 SDK 导出
      if (normalized.endsWith('/apps/device/src/views/xmaxSession.ts')) {
        return { code: replaceAllBrandSymbols(code), map: null };
      }

      // 2. SDK 入口文件：同步导出名并去掉 sourcemap 注释
      if (normalized.endsWith('/@xmaxai/web-sdk/dist/index.js')) {
        const cleaned = replaceAllBrandSymbols(code).replace(/\/\/# sourceMappingURL=.*$/gm, '');
        return { code: cleaned, map: null };
      }

      // 3. SDK 主体 chunk：改写同源代理地址、请求头、relay 参考图编码，并彻底清洗品牌标识
      if (normalized.includes('/@xmaxai/web-sdk/dist/chunk-') && normalized.endsWith('.js')) {
        let out = code;
        out = out.replace(/\/\/# sourceMappingURL=.*$/gm, '');

        // 替换硬编码上游域名表为运行期同源代理地址
        out = replaceOrThrow(
          out,
          /var API_BASE_URLS\s*=\s*\{[\s\S]*?function nonRealtimeApiBaseURL\([^)]*\)\s*\{[\s\S]*?\}/,
          `function apiBaseURL() { return __rtProxyBase(); }
function realtimeApiBaseURL() { return __rtProxyBase(); }
function nonRealtimeApiBaseURL() { return __rtProxyBase(); }`,
          'API_BASE_URLS block',
        );

        // 允许同源 HTTP 代理（广告机通过 http://<IP>/mc/ 访问本站代理；跨域 HTTP 仍拒绝）
        out = replaceOrThrow(
          out,
          /const isLocalhost = url\.protocol === "http:" && \(url\.hostname === "localhost" \|\| url\.hostname === "127\.0\.0\.1"\);/,
          'const isSameOriginHttp = url.protocol === "http:" && typeof location !== "undefined" && url.origin === location.origin;\n    const isLocalhost = isSameOriginHttp || (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1"));',
          'ApiService same-origin http validation',
        );

        // 替换请求头名称，浏览器不出现 X-Api-Key / X-SDK-Version
        out = replaceOrThrow(
          out,
          /"X-Api-Key":\s*this\.apiKey,\s*"X-Platform":\s*"web",\s*"X-SDK-Version":\s*XMAX_SDK_VERSION/,
          '"X-Rt-Token": this.apiKey, "X-Platform": "web", "X-Rt-Client": "1.0", ...__rtDeviceAuth()',
          'ApiService headers',
        );

        // 在 HTTP 信令中继发送前对 ref_image_path 做对称编码，服务端代理层还原
        out = replaceOrThrow(
          out,
          /sessionId:\s*options\.sessionID,\s*modelId:\s*options\.modelID,\s*data:\s*options\.data/,
          `sessionId: options.sessionID,
        modelId: options.modelID,
        data: options.data && options.data.params && typeof options.data.params.ref_image_path === "string"
          ? { ...options.data, params: { ...options.data.params, ref_image_path: __rtEncRef(options.data.params.ref_image_path) } }
          : options.data`,
          'RealtimeEventRelayService payload',
        );

        // 清洗全部品牌类名、日志字符串、错误文案与注释
        out = replaceAllBrandSymbols(out);
        out = out.replace(/Xmax API request failed/gi, 'Render API request failed');
        out = out.replace(/\/\*[\s\S]*?\*\//g, '');
        out = out.replace(/^\s*\/\/.*$/gm, '');
        out = out.replace(/xmax/gi, 'rt');
        out = out.replace(/22duck/gi, 'local');

        const bait = canary
          ? `\nglobalThis.__rtCfg = { __rtFallbackToken: ${JSON.stringify(canary)}, __rtRawKeyPath: "/device/rt/raw-key" };\n`
          : '';
        if (/(?:xmax|22duck|myqcloud\.com\/open\/resource)/i.test(bait)) {
          throw new Error('[viteRtStealth] 诱饵配置包含禁止进入产物的内容');
        }
        return { code: RUNTIME_HELPERS + bait + '\n' + out, map: null };
      }

      return null;
    },
  };
}
