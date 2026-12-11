// language: JavaScript (ESM) · file: packages/shared/viteAiGuard.mjs · target: Vite 8 / Rolldown
//
// 闪裳Live · 构建期反 AI 诱捕层（合规版）。
//
// 产出：
//   1. index.html：noai/noimageai 声明、版权声明、build-id、build-token（canary）。
//   2. 入口 chunk 尾部：`/*! ... */` 级版权声明 + `globalThis.__rtBuildMeta` 构建指纹。
//   3. 入口 chunk 的 sourceMappingURL + 一份纯虚构的业务源码 map（假鉴权、假调试流程、
//      假临时票据），接口全部指向服务端已存在的 D 级蜜罐。
//   4. `_guard/build.json`：本次构建 app / build / token / tokenSha256 / map 文件名，供运维
//      把 tokenSha256 写进 SECURITY_CANARY_SHA256。
//
// 不写入病毒/木马/勒索/C2/违禁材料/武器词，也不写针对外部 AI 的提示注入。
// 说明：source map 只在 DevTools 打开时被浏览器请求，正常营业页面不会触发。

import path from 'node:path';
import { createGuardIdentity, buildHtmlNotice, buildBundleBanner, buildFakeSourceMap, buildGuardManifest, assertCompliant } from './antiAiDecoys.mjs';

function entryChunk(bundle) {
  return Object.values(bundle).find(item => item.type === 'chunk' && item.isEntry);
}

export function aiGuardPlugin({ app = 'device', apiBase = '/sl/api/', enabled = true } = {}) {
  let identity = null;

  function currentIdentity() {
    if (!identity) {
      identity = createGuardIdentity({ app, apiBase });
    }
    return identity;
  }

  return {
    name: 'shanshang-ai-guard',
    apply: 'build',
    enforce: 'post',

    configResolved(config) {
      const env = config.env || {};
      identity = createGuardIdentity({
        app,
        apiBase,
        envCanary: env.VITE_RT_CANARY || process.env.VITE_RT_CANARY || '',
        buildId: env.VITE_AI_GUARD_BUILD_ID || process.env.VITE_AI_GUARD_BUILD_ID || '',
      });
    },

    transformIndexHtml(html) {
      if (!enabled) return html;
      const id = currentIdentity();
      const notice = buildHtmlNotice(id);
      let out = html;
      if (/<meta\s+name=["']robots["'][^>]*>/i.test(out)) {
        out = out.replace(/<meta\s+name=["']robots["'][^>]*>/i, notice);
      } else if (/<head(\s[^>]*)?>/i.test(out)) {
        out = out.replace(/<head(\s[^>]*)?>/i, match => `${match}\n${notice}`);
      } else {
        out = `${notice}\n${out}`;
      }
      return out;
    },

    generateBundle: {
      order: 'post',
      handler(_outputOptions, bundle) {
        if (!enabled) return;
        const id = currentIdentity();
        const entry = entryChunk(bundle);
        if (!entry) throw new Error('[ai-guard] 未找到入口 chunk，无法写入构建指纹');

        // 入口 chunk 尾部：版权声明 + 构建指纹。放在混淆器之后，明确保留。
        if (!entry.code.includes('__rtBuildMeta')) {
          entry.code += buildBundleBanner(id);
        }

        // 虚构业务源码 map：只给入口 chunk 一份，避免体积膨胀。
        const mapFile = `${entry.fileName}.map`;
        if (!entry.code.includes(`sourceMappingURL=${path.posix.basename(mapFile)}`)) {
          const sourceMap = buildFakeSourceMap(id, { file: entry.fileName });
          assertCompliant(sourceMap, 'fake source map asset');
          this.emitFile({ type: 'asset', fileName: mapFile, source: sourceMap });
          entry.code += `\n//# sourceMappingURL=${path.posix.basename(mapFile)}\n`;
        }

        this.emitFile({
          type: 'asset',
          fileName: '_guard/build.json',
          source: buildGuardManifest(id, { mapFile }),
        });

        console.log(`[ai-guard] app=${id.app} build=${id.buildId} tokenSha256=${id.canarySha256} map=${mapFile}`);
      },
    },
  };
}

export default aiGuardPlugin;
