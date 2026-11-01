import { createRouter, createWebHashHistory } from 'vue-router';
import { loadMe, store } from './store.js';

// hash 路由：nginx 不用配回退规则
const routes = [
  { path: '/', redirect: '/merchant/login' },
  { path: '/admin/login', component: () => import('./views/Login.vue'), props: { role: 'admin' }, meta: { guest: true } },
  { path: '/merchant/login', component: () => import('./views/Login.vue'), props: { role: 'merchant' }, meta: { guest: true } },
  { path: '/merchant/register', component: () => import('./views/Register.vue'), meta: { guest: true } },
  {
    path: '/admin',
    component: () => import('./views/Shell.vue'),
    meta: { role: 'admin' },
    children: [
      { path: '', redirect: '/admin/merchants' },
      { path: 'dashboard', component: () => import('./views/admin/Dashboard.vue'), meta: { title: '工作台' } },
      { path: 'merchants', component: () => import('./views/admin/Merchants.vue'), meta: { title: '商家管理' } },
      { path: 'garments', component: () => import('./views/admin/Garments.vue'), meta: { title: '服饰审核' } },
      { path: 'dicts', component: () => import('./views/admin/Dicts.vue'), meta: { title: '标签字典' } },
      { path: 'devices', component: () => import('./views/admin/Devices.vue'), meta: { title: '设备管理' } },
      { path: 'ads', component: () => import('./views/admin/Ads.vue'), meta: { title: '广告素材' } },
      { path: 'playlists', component: () => import('./views/admin/Playlists.vue'), meta: { title: '播放列表' } },
      { path: 'hot', component: () => import('./views/admin/Hot.vue'), meta: { title: '热门榜' } },
      { path: 'dramas', component: () => import('./views/admin/Dramas.vue'), meta: { title: '短剧专题' } },
      { path: 'fun', component: () => import('./views/admin/Fun.vue'), meta: { title: '玩法配置' } },
      { path: 'points', component: () => import('./views/admin/Points.vue'), meta: { title: '积分管理' } },
      { path: 'snapshots', component: () => import('./views/admin/Snapshots.vue'), meta: { title: '快照核销' } },
      { path: 'settings', component: () => import('./views/admin/Settings.vue'), meta: { title: '平台设置' } },
      { path: 'audit-logs', component: () => import('./views/admin/AuditLogs.vue'), meta: { title: '操作日志' } },
      // Phase 7：数据统计、留言反馈、站点信息
      { path: 'stats', component: () => import('./views/admin/Stats.vue'), meta: { title: '数据统计' } },
      { path: 'feedback', component: () => import('./views/admin/Feedback.vue'), meta: { title: '留言反馈' } },
      { path: 'site-extras', component: () => import('./views/admin/SiteExtras.vue'), meta: { title: '站点信息' } },
      { path: 'password', component: () => import('./views/Password.vue'), meta: { title: '修改口令' } },
    ],
  },
  {
    path: '/merchant',
    component: () => import('./views/Shell.vue'),
    meta: { role: 'merchant' },
    children: [
      { path: '', redirect: '/merchant/home' },
      { path: 'home', component: () => import('./views/merchant/Home.vue'), meta: { title: '账号概览' } },
      { path: 'garments', component: () => import('./views/merchant/Garments.vue'), meta: { title: '我的服饰' } },
      { path: 'points', component: () => import('./views/merchant/Points.vue'), meta: { title: '积分与充值' } },
      // 也是手机扫码入口：/s/<token> 页底部“商家核销”链到 #/merchant/redeem?token=<token>
      { path: 'redeem', component: () => import('./views/merchant/Redeem.vue'), meta: { title: '核销' } },
      // Phase 7：数据统计、联系我们、留言反馈、打赏作者
      { path: 'stats', component: () => import('./views/merchant/Stats.vue'), meta: { title: '数据统计' } },
      { path: 'contact', component: () => import('./views/merchant/Contact.vue'), meta: { title: '联系我们' } },
      { path: 'feedback', component: () => import('./views/merchant/Feedback.vue'), meta: { title: '留言反馈' } },
      { path: 'tip', component: () => import('./views/merchant/Tip.vue'), meta: { title: '打赏作者' } },
      { path: 'password', component: () => import('./views/Password.vue'), meta: { title: '修改密码' } },
    ],
  },
  { path: '/:pathMatch(.*)*', component: () => import('./views/NotFound.vue'), meta: { title: '页面不存在' } },
];

export const router = createRouter({ history: createWebHashHistory(), routes });

// 只做页面跳转体验；真正的权限在服务端判断
router.beforeEach(async (to) => {
  if (!store.loaded) await loadMe();
  const role = to.matched.find((r) => r.meta.role)?.meta.role;
  const account = store.account;
  if (role) {
    // 带上原地址，登录后回到这里（手机扫码核销要用）
    if (!account || account.role !== role) return { path: `/${role}/login`, query: { redirect: to.fullPath } };
    return true;
  }
  if (to.meta.guest && account) return account.role === 'admin' ? '/admin' : '/merchant';
  return true;
});

// 浏览器标签页标题跟随页面
const GUEST_TITLE = { '/admin/login': '总后台登录', '/merchant/login': '商家登录', '/merchant/register': '商家注册' };
router.afterEach((to) => {
  const page = to.meta.title || GUEST_TITLE[to.path];
  const site = `${store.settings.platformName} 后台`;
  document.title = page ? `${page} - ${site}` : site;
});

// 发版后旧页面的懒加载 chunk 已被删除：整页刷新一次拿新版本（用 sessionStorage 防止死循环）
const RELOAD_KEY = 'sl_chunk_reload';
router.onError((err, to) => {
  const msg = String(err?.message ?? '');
  if (!/dynamically imported module|Importing a module script failed|Failed to fetch/i.test(msg)) return;
  if (sessionStorage.getItem(RELOAD_KEY)) return;
  sessionStorage.setItem(RELOAD_KEY, '1');
  location.hash = to.fullPath;
  location.reload();
});
router.afterEach(() => sessionStorage.removeItem(RELOAD_KEY));
