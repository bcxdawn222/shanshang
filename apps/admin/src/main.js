import './initAntiDevtool.js';
import { ElLoading, ElMessage } from 'element-plus';
import 'element-plus/es/components/loading/style/css';
import 'element-plus/es/components/message/style/css';
import 'element-plus/es/components/message-box/style/css';
// 商家后台暗色主题（SET-04）：html.dark 时生效
import 'element-plus/theme-chalk/dark/css-vars.css';
import { createApp } from 'vue';
import App from './App.vue';
import { bumpSessionEpoch, onUnauthorized } from './api.js';
import { router } from './router.js';
import { at } from './i18n';
import { loadPublicSettings, store } from './store.js';
// 苹果毛玻璃主题：须在 Element Plus（含 dark css-vars）之后引入，才能覆盖其变量
import './glass.css';
// 毛玻璃工具类（.glass / .glass-light / .glass-dark / .glass-hover），components/glass/ 依赖它
import './glass-utils.css';
import './style.css';
import './merchant.css';

// 会话过期 / 账号被停用 / 密码被重置：清账号并回到对应登录页，登录后回到原页面。
// 并发请求会同时 401，用标记只处理一次
let redirecting = false;
onUnauthorized(() => {
  if (redirecting) return;
  const role = store.account?.role ?? (router.currentRoute.value.path.startsWith('/admin') ? 'admin' : 'merchant');
  const current = router.currentRoute.value.fullPath;
  if (current.startsWith(`/${role}/login`)) return;
  redirecting = true;
  bumpSessionEpoch();
  store.account = null;
  store.loaded = true;
  ElMessage.warning({ message: at('登录已失效，请重新登录', 'Your session expired. Please sign in again.'), grouping: true });
  router.replace({ path: `/${role}/login`, query: { redirect: current } }).finally(() => {
    redirecting = false;
  });
});

loadPublicSettings();
const app = createApp(App);
// 兜底：未捕获的组件错误只记日志，不让整页白屏
app.config.errorHandler = (err) => console.error(err);
app.directive('loading', ElLoading.directive);
app.use(router).mount('#app');
