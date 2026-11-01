import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

// 线上挂在 nginx 的 /sl/admin/ 下，接口在 /sl/api/；开发时 /api 代理到本机服务端
export default defineConfig(({ command }) => ({
  base: command === 'build' ? process.env.ADMIN_BASE || '/sl/admin/' : '/',
  plugins: [vue()],
  build: {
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
    proxy: { '/api': 'http://127.0.0.1:8300', '/s/': 'http://127.0.0.1:8300' },
  },
}));
