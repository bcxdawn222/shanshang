import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { resolveProductEdition } from '../../packages/shared/buildEdition.ts';
import { rtStealthPlugin } from '../../packages/shared/viteRtStealth.mjs';
import { businessObfuscator } from '../../packages/shared/viteObfuscator.mjs';
import { aiGuardPlugin } from '../../packages/shared/viteAiGuard.mjs';

// 玩法共用纯逻辑直接引用 packages/shared 源码（零依赖 ESM），不走 npm 包
const deviceRoot = fileURLToPath(new URL('.', import.meta.url));
const sharedSrc = fileURLToPath(new URL('../../packages/shared/src', import.meta.url));

// 设备入口独立挂在 /mc/，后台和接口继续使用 /sl/；开发时 /api 代理到本机服务端。
export default defineConfig(({ command }) => ({
  base: command === 'build' ? process.env.DEVICE_BASE || '/mc/' : '/',
  plugins: [rtStealthPlugin(), businessObfuscator({ appRoot: deviceRoot }),
    aiGuardPlugin({ app: 'device', apiBase: process.env.DEVICE_API_BASE || '/sl/api/' })],
  define: {
    'import.meta.env.VITE_PRODUCT_EDITION': JSON.stringify(resolveProductEdition()),
    'import.meta.env.VITE_DEVICE_API_BASE': JSON.stringify(command === 'build' ? process.env.DEVICE_API_BASE || '/sl/api/' : '/api/'),
    'import.meta.env.VITE_DEVICE_HOME': JSON.stringify(command === 'build' ? process.env.DEVICE_HOME || 'demo' : ''),
    'import.meta.env.VITE_DEVTOOL_BYPASS_MD5': JSON.stringify(process.env.VITE_DEVTOOL_BYPASS_MD5 || ''),
  },
  resolve: {
    alias: { '@shanshang/shared': `${sharedSrc}/index.js` },
  },
  build: {
    outDir: process.env.FRONTEND_OUT_DIR || 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        // 中性 chunk 命名：不暴露任何上游/RTC/云存储 SDK 名称
        chunkFileNames: chunk => chunk.facadeModuleId?.replaceAll('\\', '/')
          .endsWith('/@xmaxai/web-sdk/dist/index.js')
          ? 'assets/rt-core-[hash].js' : 'assets/m-[hash].js',
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5190,
    proxy: { '/api': process.env.DEVICE_API_TARGET || 'http://127.0.0.1:8300' },
    fs: { allow: [deviceRoot, sharedSrc] },
  },
}));
