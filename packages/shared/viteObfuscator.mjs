import { createRequire } from 'node:module';
import path from 'node:path';
import { ABUSE_FORBIDDEN } from './antiAiDecoys.mjs';

const FULL_OBFUSCATOR_OPTIONS = {
  compact: true,
  target: 'browser',
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: false,
  stringArray: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayThreshold: 0.75,
  stringArrayEncoding: ['rc4'],
  stringArrayWrappersCount: 2,
  stringArrayWrappersType: 'function',
  splitStrings: true,
  splitStringsChunkLength: 10,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.35,
  deadCodeInjection: true,
  deadCodeInjectionThreshold: 0.15,
  numbersToExpressions: true,
  simplify: true,
  transformObjectKeys: false,
  selfDefending: true,
  debugProtection: false,
  disableConsoleOutput: false,
};

// 实时引擎核心 chunk：只做字符串加密与标识符混淆，不开控制流平坦化与死代码，确保 30fps RTC 零额外开销
const ENGINE_OBFUSCATOR_OPTIONS = {
  compact: true,
  target: 'browser',
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: false,
  stringArray: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayThreshold: 0.9,
  stringArrayEncoding: ['rc4'],
  stringArrayWrappersCount: 1,
  stringArrayWrappersType: 'function',
  splitStrings: true,
  splitStringsChunkLength: 12,
  controlFlowFlattening: false,
  deadCodeInjection: false,
  numbersToExpressions: false,
  simplify: true,
  transformObjectKeys: false,
  selfDefending: false,
  debugProtection: false,
  disableConsoleOutput: false,
};

export const VOICE_VENDOR_RE = /dashscope|bailian|aliyuncs|cosyvoice|paraformer|\bqwen(?:[-_][a-z0-9.]+)?\b|\bopenai(?:_compat)?\b/i;
const FORBIDDEN_FILENAMES_RE = /(?:xmax|22duck|agora|trtc|cos-js-sdk|dashscope|bailian|aliyuncs|cosyvoice|paraformer)/i;
export const FORBIDDEN_CONTENT_RE = new RegExp(`(?:xmax|22duck|myqcloud\\.com/open/resource|${VOICE_VENDOR_RE.source})`, 'i');

function isRtCoreChunk(fileName) {
  return /(?:^|\/)rt-core-[A-Za-z0-9_-]+\.js$/.test(fileName);
}

function isPureThirdPartyChunk(chunk) {
  const ids = Array.isArray(chunk.moduleIds) ? chunk.moduleIds : [];
  if (!ids.length) return false;
  return ids.every((id) => {
    const normalized = String(id).replaceAll('\\', '/');
    return normalized.includes('/node_modules/') || normalized.startsWith('\0');
  });
}

/**
 * Vite 8 / Rolldown 生产构建后处理混淆与零泄露门禁插件（基于开源 javascript-obfuscator）：
 * - 自研业务 chunk：全量混淆（RC4 字符串池、十六进制标识、适度控制流平坦化、自防御）；
 * - 实时引擎 rt-core chunk：轻量零卡顿混淆（RC4 字符串池 + 十六进制标识）；
 * - 其他第三方大库（RTC / MediaPipe / Vue / Element Plus）：保持原生执行性能，文件名完全中性化；
 * - 零泄露门禁：任一产物文件名或业务/引擎/HTML 内容含上游品牌/域名痕迹即中止构建。
 */
export function businessObfuscator({ appRoot, checkBrandLeak = true } = {}) {
  let obfuscator = null;
  const loadObfuscator = () => {
    if (!obfuscator) {
      const req = createRequire(path.join(appRoot, 'package.json'));
      obfuscator = req('javascript-obfuscator');
    }
    return obfuscator;
  };

  return {
    name: 'shanshang-business-obfuscator',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_outputOptions, bundle) {
        const skipObf = process.env.DISABLE_OBFUSCATION === '1';
        const engine = skipObf ? null : loadObfuscator();

        for (const [fileName, item] of Object.entries(bundle)) {
          if (checkBrandLeak && (FORBIDDEN_FILENAMES_RE.test(fileName) || VOICE_VENDOR_RE.test(fileName))) {
            throw new Error(`[stealth-gate] 禁止产物文件名暴露上游厂商名称：${fileName}`);
          }
          if (item.type === 'asset' && fileName.endsWith('.html')) {
            const text = typeof item.source === 'string' ? item.source : Buffer.from(item.source).toString('utf8');
            if (checkBrandLeak && FORBIDDEN_CONTENT_RE.test(text)) {
              throw new Error(`[stealth-gate] HTML 产物存在上游品牌/域名痕迹：${fileName}`);
            }
            continue;
          }
          if (item.type !== 'chunk' || !fileName.endsWith('.js')) continue;

          const rtCore = isRtCoreChunk(fileName);
          const thirdParty = isPureThirdPartyChunk(item);

          // 混淆前先执行一次零泄露检查，真实明文泄露立即报错中止
          if (checkBrandLeak && (rtCore || !thirdParty)) {
            const preHit = item.code.match(FORBIDDEN_CONTENT_RE);
            if (preHit) {
              throw new Error(`[stealth-gate] 产物 ${fileName} 源码存在未清洗的上游痕迹：${preHit[0]}`);
            }
          }

          if (!skipObf) {
            const opts = rtCore ? ENGINE_OBFUSCATOR_OPTIONS : (!thirdParty && item.code.length <= 600 * 1024 ? FULL_OBFUSCATOR_OPTIONS : null);
            if (opts) {
              let obfuscated = '';
              for (let attempt = 0; attempt < 5; attempt += 1) {
                obfuscated = engine.obfuscate(item.code, { ...opts, seed: attempt === 0 ? 0 : Math.floor(Math.random() * 1e9) + 1 }).getObfuscatedCode();
                if (!checkBrandLeak || (!FORBIDDEN_CONTENT_RE.test(obfuscated) && !ABUSE_FORBIDDEN.test(obfuscated))) break;
              }
              item.code = obfuscated;
            }
          }

          // 零泄露校验覆盖所有业务 chunk 与 rt-core chunk（跳过纯第三方二进制/WASM 库避免随机 base64 误判）
          if (checkBrandLeak && (rtCore || !thirdParty)) {
            const hit = item.code.match(FORBIDDEN_CONTENT_RE) || item.code.match(ABUSE_FORBIDDEN);
            if (hit) {
              throw new Error(`[stealth-gate] 产物 ${fileName} 存在未清洗的上游痕迹：${hit[0]}`);
            }
          }
        }
      },
    },
  };
}
