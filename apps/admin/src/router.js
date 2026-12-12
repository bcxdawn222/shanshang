import { watch } from 'vue';
import { createRouter, createWebHashHistory } from 'vue-router';
import { loadMe, store } from './store.js';
import { adminOverseasRoutes, merchantOverseasRoutes } from './api/overseas';
import { adminLocale, at, trNavTitle } from './i18n';
import { allowedMerchantPages } from './api/features';
import { saveRemembered } from './composables/useRemember';
import { mediaUrl } from './api.js';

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
      { path: 'garments', component: () => import('./views/admin/Garments.vue'), meta: { title: '服饰管理' } },
      { path: 'dicts', component: () => import('./views/admin/Dicts.vue'), meta: { title: '标签字典' } },
      { path: 'devices', component: () => import('./views/admin/Devices.vue'), meta: { title: '设备管理' } },
      { path: 'hours', component: () => import('./views/admin/Hours.vue'), meta: { title: '设备时长' } },
      { path: 'security', component: () => import('./views/admin/Security.vue'), meta: { title: '安全中心' } },
      { path: 'ads', component: () => import('./views/admin/Ads.vue'), meta: { title: '广告素材' } },
      { path: 'playlists', component: () => import('./views/admin/Playlists.vue'), meta: { title: '播放列表' } },
      { path: 'character-ads', component: () => import('./views/admin/CharacterAds.vue'), meta: { title: '角色广告浮窗' } },
      { path: 'hot', component: () => import('./views/admin/Hot.vue'), meta: { title: '热门榜' } },
      { path: 'dramas', component: () => import('./views/admin/Dramas.vue'), meta: { title: '短剧专题' } },
      { path: 'fun', component: () => import('./views/admin/Fun.vue'), meta: { title: '玩法配置' } },
      { path: 'consumer-content', component: () => import('./views/admin/ConsumerContent.vue'), meta: { title: '线上款式与角色' } },
      { path: 'consumer-orders', component: () => import('./views/admin/ConsumerOrders.vue'), meta: { title: '顾客订单与结算' } },
      { path: 'size-charts', component: () => import('./views/admin/SizeCharts.vue'), meta: { title: '品牌尺码表' } },
      { path: 'points', component: () => import('./views/admin/Points.vue'), meta: { title: '积分管理' } },
      { path: 'snapshots', component: () => import('./views/admin/Snapshots.vue'), meta: { title: '快照核销' } },
      { path: 'settings', component: () => import('./views/admin/Settings.vue'), meta: { title: '平台设置' } },
      { path: 'overseas-settings', component: () => import('./views/admin/OverseasSettings.vue'), meta: { title: '海外与加速配置' } },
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
      { path: 'overseas/upload', component: () => import('./views/merchant/OverseasUpload.vue'), meta: { title: '服饰上传' } },
      { path: 'overseas/points', component: () => import('./views/merchant/OverseasPoints.vue'), meta: { title: '积分看板与充值' } },
      { path: 'overseas/boost', component: () => import('./views/merchant/OverseasBoost.vue'), meta: { title: '加速训练' } },
      { path: 'home', component: () => import('./views/merchant/Home.vue'), meta: { title: '账号概览' } },
      { path: 'garments', component: () => import('./views/merchant/Garments.vue'), meta: { title: '我的服饰' } },
      { path: 'size-charts', component: () => import('./views/merchant/SizeCharts.vue'), meta: { title: '品牌尺码表' } },
      { path: 'points', component: () => import('./views/merchant/Points.vue'), meta: { title: '积分与充值' } },
      // 也是手机扫码入口：/s/<token> 页底部“商家核销”链到 #/merchant/redeem?token=<token>
      { path: 'redeem', component: () => import('./views/merchant/Redeem.vue'), meta: { title: '促销核销' } },
      { path: 'settings', component: () => import('./views/merchant/MerchantSettings.vue'), meta: { title: '设置' } },
      { path: 'profile', component: () => import('./views/merchant/MerchantProfile.vue'), meta: { title: '店铺资料' } },
      // Phase 7：数据统计、联系我们、留言反馈、打赏作者
      { path: 'stats', component: () => import('./views/merchant/Stats.vue'), meta: { title: '数据统计' } },
      { path: 'devices', component: () => import('./views/merchant/Devices.vue'), meta: { title: '我的设备' } },
      { path: 'contact', component: () => import('./views/merchant/Contact.vue'), meta: { title: '联系我们' } },
      { path: 'feedback', component: () => import('./views/merchant/Feedback.vue'), meta: { title: '留言反馈' } },
      { path: 'tip', component: () => import('./views/merchant/Tip.vue'), meta: { title: '打赏作者' } },
      { path: 'services', component: () => import('./views/merchant/Services.vue'), meta: { title: '增值服务' } },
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
    if (store.edition.uiMode === 'overseas') {
      const allowed = role === 'admin' ? adminOverseasRoutes : merchantOverseasRoutes;
      if (!allowed.includes(to.path)) return role === 'admin' ? '/admin/merchants' : '/merchant/overseas/upload';
    }
    // 国内商家：没开通的增值服务页面进不去，转到增值服务页（账号概览等默认页转到我的服饰）
    if (role === 'merchant') {
      const pages = allowedMerchantPages(store.features);
      if (pages && !pages.includes(to.path)) {
        const locked = store.features?.items.some((i) => i.page === to.path);
        return locked && to.path !== '/merchant/home' ? '/merchant/services' : '/merchant/garments';
      }
    }
    return true;
  }
  if (account && store.edition.uiMode === 'overseas' && !to.meta.guest) {
    return account.role === 'admin' ? '/admin/merchants' : '/merchant/overseas/upload';
  }
  if (to.meta.guest && account) return account.role === 'admin' ? '/admin' : '/merchant';
  return true;
});

// 浏览器标签页标题跟随页面
// 1×1 透明图：商家没上传标志时的标签页图标
const BLANK_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const GUEST_TITLE = { '/admin/login': '总后台登录', '/merchant/login': '商家登录', '/merchant/register': '商家注册' };
function updateTitle(to) {
  const page = trNavTitle(to.meta.title || GUEST_TITLE[to.path]);
  // 国内商家这一侧不出现平台名：登录后用商家的显示名称，没登录用系统名称「AI智能试衣镜后台系统」
  const merchantSide = store.edition.uiMode !== 'overseas' && to.path.startsWith('/merchant');
  const a = store.account?.role === 'merchant' ? store.account : null;
  const name = store.edition.uiMode === 'overseas' && store.settings.platformName === '闪裳Live' ? at('闪裳Live', 'Shanshang Live') : store.settings.platformName;
  const site = merchantSide
    ? (a && (a.nickname || a.merchant?.brandName)) || at('AI智能试衣镜后台系统', 'AI Smart Fitting Mirror Console')
    : `${name} ${at('后台', 'Portal')}`;
  document.title = page ? `${page} - ${site}` : site;
  // 标签页图标：国内商家这一侧用商家自己的标志，没上传就留空，不显示平台的 S 标志；总后台照旧
  const icon = merchantSide ? mediaUrl(a?.merchant?.logoUrl) || BLANK_ICON : '/favicon.png';
  for (const rel of ['icon', 'apple-touch-icon']) {
    const el = document.querySelector(`link[rel="${rel}"]`);
    if (el && el.getAttribute('href') !== icon) el.setAttribute('href', icon);
  }
}
router.afterEach(updateTitle);
// 记住每个角色上次打开的页面（按账号），重新登录后回到这里
router.afterEach((to) => {
  const role = to.matched.find((r) => r.meta.role)?.meta.role;
  if (role && store.account?.role === role) saveRemembered(`lastPage.${role}`, to.fullPath);
});
// 语言、平台名、商家显示名称、商家标志变了都刷新标题和图标
watch([adminLocale, () => store.settings.platformName, () => store.account?.nickname, () => store.account?.merchant?.logoUrl, () => store.edition.uiMode],
  () => updateTitle(router.currentRoute.value));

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
