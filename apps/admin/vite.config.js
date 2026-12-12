import { fileURLToPath } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';
import Components from 'unplugin-vue-components/vite';
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers';
import { resolveProductEdition } from '../../packages/shared/buildEdition.ts';
import { businessObfuscator } from '../../packages/shared/viteObfuscator.mjs';
import { aiGuardPlugin } from '../../packages/shared/viteAiGuard.mjs';

const adminRoot = fileURLToPath(new URL('.', import.meta.url));

// 线上挂在 nginx 的 /sl/admin/ 下，接口在 /sl/api/；开发时 /api 代理到本机服务端
export default defineConfig(({ command }) => ({
  base: command === 'build' ? process.env.ADMIN_BASE || '/sl/admin/' : '/',
  plugins: [vue(), Components({ dirs: [], dts: false, directives: false, resolvers: [ElementPlusResolver({ importStyle: 'css' })] }),
    businessObfuscator({ appRoot: adminRoot }),
    aiGuardPlugin({ app: 'admin', apiBase: '/sl/api/' })],
  define: {
    'import.meta.env.VITE_PRODUCT_EDITION': JSON.stringify(resolveProductEdition()),
    'import.meta.env.VITE_DEVTOOL_BYPASS_MD5': JSON.stringify(process.env.VITE_DEVTOOL_BYPASS_MD5 || ''),
  },
  build: {
    outDir: process.env.FRONTEND_OUT_DIR || 'dist',
    sourcemap: false,
    // 将全部后台样式（含路由懒加载页与移动端媒体查询）合并进首屏样式表，
    // 彻底避免构建后混淆影响 Vite 动态 CSS preload，消除桌面端/手机端样式丢失。
    cssCodeSplit: false,
    rolldownOptions: {
      output: {
        // vendor 单独成 chunk，业务代码变动时不影响其长期缓存。
        // vue 组优先级更高：element-plus 组会递归带上依赖，先把 vue 系拿走，避免被并进 element-plus
        codeSplitting: {
          groups: [
            { name: 'vue-vendor', test: /node_modules[\\/](vue|@vue|vue-router)[\\/]/, priority: 20 },
            { name: 'element-plus', test: /node_modules[\\/](element-plus|@element-plus)[\\/]/, priority: 10 },
          ],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5180,
    // /s/ 是快照页和快照图（服务端直出，不在 /api 下）；带斜杠，免得误匹配 /src/
    proxy: { '/api': process.env.API_PROXY_TARGET || 'http://127.0.0.1:8300', '/s/': process.env.API_PROXY_TARGET || 'http://127.0.0.1:8300' },
  },
}));
