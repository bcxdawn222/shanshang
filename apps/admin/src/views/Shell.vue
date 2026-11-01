<template>
  <el-container class="shell">
    <!-- 键盘用户跳过侧栏菜单；平时视觉隐藏，获得焦点才显示 -->
    <a href="#main" class="skip-link" @click.prevent="focusMain">跳到主内容</a>
    <el-aside width="200px" class="aside">
      <Brand class="aside-brand" />
      <div class="role">{{ isAdmin ? '总后台' : '商家后台' }}</div>
      <!-- 相关栏目合并成分组，点开再选二级功能；当前页所在分组默认展开 -->
      <el-menu :default-active="route.path" :default-openeds="openeds" router class="menu">
        <template v-for="m in menus" :key="m.path || m.title">
          <el-sub-menu v-if="m.children" :index="m.title">
            <template #title>
              <el-icon><component :is="m.icon" /></el-icon>
              <span>{{ m.title }}</span>
            </template>
            <el-menu-item v-for="c in m.children" :key="c.path" :index="c.path">{{ c.title }}</el-menu-item>
          </el-sub-menu>
          <el-menu-item v-else :index="m.path">
            <el-icon><component :is="m.icon" /></el-icon>
            <span>{{ m.title }}</span>
          </el-menu-item>
        </template>
      </el-menu>
    </el-aside>
    <!-- 顶栏换成 GlassNavbar 后 el-container 识别不到 ElHeader，需显式 vertical -->
    <el-container direction="vertical">
      <GlassNavbar class="header">
        <template #brand>
          <!-- 窄屏侧栏隐藏，改由汉堡按钮打开抽屉菜单 -->
          <el-button
            v-if="isMobile"
            link
            class="nav-toggle"
            aria-label="打开菜单"
            :aria-expanded="drawerOpen ? 'true' : 'false'"
            aria-controls="mobile-nav"
            @click="drawerOpen = true"
          >
            <el-icon :size="20"><Expand /></el-icon>
          </el-button>
          <!-- 面包屑：分组 / 页面；窄屏或不属于分组时只显示页面名，避免挤压汉堡按钮 -->
          <el-breadcrumb v-if="!isMobile && crumbGroup" separator="/" class="title crumbs">
            <el-breadcrumb-item>{{ crumbGroup }}</el-breadcrumb-item>
            <el-breadcrumb-item>{{ route.meta.title }}</el-breadcrumb-item>
          </el-breadcrumb>
          <span v-else class="title">{{ route.meta.title }}</span>
        </template>
        <template #right>
          <div class="user">
            <!-- SET-04：商家后台黑 / 白主题，只影响后台自身 -->
            <el-switch
              v-if="!isAdmin"
              :model-value="merchantTheme === 'dark'"
              inline-prompt
              :active-icon="Moon"
              :inactive-icon="Sunny"
              aria-label="切换黑 / 白主题"
              @change="(v) => setMerchantTheme(v ? 'dark' : 'light')"
            />
            <!-- 竖线把主题开关和账号 / 退出分开，避免误点 -->
            <span v-if="!isAdmin" class="user-sep" aria-hidden="true"></span>
            <span class="user-name">{{ store.account?.nickname || store.account?.username }}</span>
            <el-button link type="primary" class="logout" @click="onLogout">退出</el-button>
          </div>
        </template>
      </GlassNavbar>
      <el-main id="main" ref="mainRef" tabindex="-1" class="main">
        <router-view />
      </el-main>
    </el-container>
    <!-- 手机端抽屉菜单：默认 append-to-body，不受顶栏 backdrop-filter 影响；菜单数据与侧栏共用 menus / openeds -->
    <el-drawer v-if="isMobile" v-model="drawerOpen" append-to-body direction="ltr" size="240px" title="菜单" class="nav-drawer">
      <div id="mobile-nav">
        <Brand class="aside-brand" />
        <div class="role">{{ isAdmin ? '总后台' : '商家后台' }}</div>
        <el-menu :default-active="route.path" :default-openeds="openeds" router class="menu">
          <template v-for="m in menus" :key="m.path || m.title">
            <el-sub-menu v-if="m.children" :index="m.title">
              <template #title>
                <el-icon><component :is="m.icon" /></el-icon>
                <span>{{ m.title }}</span>
              </template>
              <el-menu-item v-for="c in m.children" :key="c.path" :index="c.path">{{ c.title }}</el-menu-item>
            </el-sub-menu>
            <el-menu-item v-else :index="m.path">
              <el-icon><component :is="m.icon" /></el-icon>
              <span>{{ m.title }}</span>
            </el-menu-item>
          </template>
        </el-menu>
      </div>
    </el-drawer>
  </el-container>
</template>

<script setup>
import {
  ChatDotRound,
  Coin,
  DataLine,
  Expand,
  HomeFilled,
  Key,
  MagicStick,
  Monitor,
  Moon,
  Picture,
  Setting,
  Shop,
  Stamp,
  Sunny,
  User,
  Wallet,
} from '@element-plus/icons-vue';
import { computed, nextTick, onBeforeUnmount, ref, watch, watchEffect } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Brand from '../components/Brand.vue';
import { GlassNavbar } from '../components/glass/index.js';
import { logout, store } from '../store.js';
import { applyTheme, merchantTheme, setMerchantTheme } from '../theme.js';

const route = useRoute();
const router = useRouter();
const isAdmin = computed(() => store.account?.role === 'admin');
// 总后台始终白色；商家后台按本地保存的主题
watchEffect(() => applyTheme(store.account?.role));

// 菜单只是入口，权限以服务端为准；有 children 的是分组（二级菜单）
const menus = computed(() =>
  isAdmin.value
    ? [
        { path: '/admin/dashboard', title: '工作台', icon: HomeFilled },
        {
          title: '商家与服饰',
          icon: Shop,
          children: [
            { path: '/admin/merchants', title: '商家管理' },
            { path: '/admin/garments', title: '服饰审核' },
            { path: '/admin/dicts', title: '标签字典' },
          ],
        },
        {
          title: '设备与投放',
          icon: Monitor,
          children: [
            { path: '/admin/devices', title: '设备管理' },
            { path: '/admin/ads', title: '广告素材' },
            { path: '/admin/playlists', title: '播放列表' },
          ],
        },
        {
          title: '内容运营',
          icon: MagicStick,
          children: [
            { path: '/admin/hot', title: '热门榜' },
            { path: '/admin/dramas', title: '短剧专题' },
            { path: '/admin/fun', title: '玩法配置' },
          ],
        },
        {
          title: '积分与核销',
          icon: Coin,
          children: [
            { path: '/admin/points', title: '积分管理' },
            { path: '/admin/snapshots', title: '快照核销' },
          ],
        },
        { path: '/admin/stats', title: '数据统计', icon: DataLine },
        {
          title: '系统设置',
          icon: Setting,
          children: [
            { path: '/admin/settings', title: '平台设置' },
            { path: '/admin/site-extras', title: '站点信息' },
            { path: '/admin/feedback', title: '留言反馈' },
            { path: '/admin/audit-logs', title: '操作日志' },
            { path: '/admin/password', title: '修改口令' },
          ],
        },
      ]
    : [
        { path: '/merchant/home', title: '账号概览', icon: User },
        { path: '/merchant/garments', title: '我的服饰', icon: Picture },
        { path: '/merchant/points', title: '积分与充值', icon: Wallet },
        { path: '/merchant/redeem', title: '核销', icon: Stamp },
        { path: '/merchant/stats', title: '数据统计', icon: DataLine },
        {
          title: '帮助与反馈',
          icon: ChatDotRound,
          children: [
            { path: '/merchant/contact', title: '联系我们' },
            { path: '/merchant/feedback', title: '留言反馈' },
            { path: '/merchant/tip', title: '打赏作者' },
          ],
        },
        { path: '/merchant/password', title: '修改密码', icon: Key },
      ],
);

// 当前页所在的分组默认展开
const openeds = computed(() =>
  menus.value.filter((m) => m.children?.some((c) => c.path === route.path)).map((m) => m.title),
);

// 窄屏判断与 CSS 断点保持一致（max-width: 768px）
const mq = window.matchMedia('(max-width: 768px)');
const isMobile = ref(mq.matches);
const drawerOpen = ref(false);
function onMqChange(e) {
  isMobile.value = e.matches;
  if (!e.matches) drawerOpen.value = false;
}
mq.addEventListener('change', onMqChange);
onBeforeUnmount(() => mq.removeEventListener('change', onMqChange));
// 点菜单跳转后自动收起抽屉
watch(
  () => route.fullPath,
  () => {
    drawerOpen.value = false;
  },
);

// 面包屑：反查当前页所属分组，不属于分组时为空
const crumbGroup = computed(
  () => menus.value.find((m) => m.children?.some((c) => c.path === route.path))?.title || '',
);

// 跳到主内容 / 路由切换后把焦点移到 el-main，方便键盘和读屏用户从内容开始
const mainRef = ref();
function focusMain() {
  const el = mainRef.value?.$el ?? document.getElementById('main');
  el?.focus({ preventScroll: true });
}
watch(
  () => route.fullPath,
  () => nextTick(focusMain),
);

async function onLogout() {
  const role = store.account?.role ?? 'merchant';
  await logout();
  router.replace(`/${role}/login`);
}
</script>

<style scoped>
.shell {
  height: 100%;
}
/* 侧栏 / 顶栏是 el-main 的兄弟节点，可以加 backdrop-filter；
   不要加在 .shell / el-main 上，否则 el-dialog 的 fixed 遮罩会被限制在里面 */
.aside {
  background: var(--glass-bg);
  border-right: 1px solid var(--glass-edge);
  box-shadow: 1px 0 0 var(--glass-border) inset;
  -webkit-backdrop-filter: var(--glass-blur);
  backdrop-filter: var(--glass-blur);
  overflow-y: auto;
}
.aside-brand {
  padding: 20px 16px 4px;
}
/* 56px = Brand 左内边距 16 + Logo 32 + 间距 8，角色名与平台名左对齐；下方细线把品牌区和菜单分开 */
.role {
  margin: 0 8px 8px;
  padding: 0 6px 12px 48px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  border-bottom: 1px solid var(--glass-hairline);
}
.menu {
  border-right: none;
}
/* 分组标题与一级菜单项同样的胶囊样式；二级项缩进对齐分组文字（glass.css 对一级项强制了 12px 左边距） */
.menu :deep(.el-sub-menu__title) {
  height: 40px;
  line-height: 40px;
  margin: 2px 8px;
  padding-left: 12px !important;
  border-radius: 10px;
  font-weight: 500;
}
/* 当前页所在分组：标题加粗，一眼看出在哪一组 */
.menu :deep(.el-sub-menu.is-active > .el-sub-menu__title) {
  font-weight: 600;
  color: var(--el-text-color-primary);
}
.menu :deep(.el-sub-menu .el-menu) {
  padding: 0;
}
.menu :deep(.el-sub-menu .el-menu-item) {
  height: 36px;
  line-height: 36px;
  margin: 1px 8px;
  padding-left: 32px !important;
  border-radius: 10px;
}
/* 选中项：胶囊底色之外再加一条 3px 主色竖条，浅色玻璃上也够醒目 */
.menu :deep(.el-menu-item) {
  position: relative;
}
.menu :deep(.el-menu-item.is-active)::before {
  content: '';
  position: absolute;
  left: 0;
  top: 50%;
  width: 3px;
  height: 16px;
  /* 装饰线例外：3px 竖条不套用圆角刻度，2px 只为端头柔和 */
  border-radius: 2px;
  background: var(--el-color-primary);
  transform: translateY(-50%);
}
/* 玻璃面 / 吸顶 / 高度由 GlassNavbar 负责；它是 el-main 的兄弟节点，可以带 backdrop-filter */
.header {
  /* 56px = 40px 控件 + 上下各 8px；左右 20px 与 el-main 内边距对齐 */
  --glass-navbar-height: 56px;
  flex-shrink: 0;
  justify-content: space-between;
}
.nav-toggle {
  margin-right: -4px;
  color: var(--el-text-color-primary);
}
.title {
  font-size: 15px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}
.user {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 40px;
  font-size: 14px;
  line-height: 20px;
  color: var(--el-text-color-regular);
}
.user-sep {
  width: 1px;
  height: 16px;
  background: var(--el-border-color-light);
}
/* 昵称过长时截断，不把退出按钮挤出顶栏 */
.user-name {
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 退出按钮给足点击区域（link 按钮默认没有高度） */
.logout {
  height: 32px;
  padding: 0 4px;
}
/* 面包屑字号沿用标题；分组名用次要色，当前页用主色 */
.crumbs {
  line-height: 1;
}
.crumbs :deep(.el-breadcrumb__inner) {
  font-weight: 400;
  color: var(--el-text-color-secondary);
}
.crumbs :deep(.el-breadcrumb__item:last-child .el-breadcrumb__inner) {
  font-weight: 600;
  color: var(--el-text-color-primary);
}
/* 跳到主内容：视觉隐藏，Tab 聚焦时显示在左上角 */
.skip-link {
  position: absolute;
  left: 8px;
  top: 8px;
  z-index: 100;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--el-color-primary);
  color: var(--el-color-white);
  font-size: 14px;
  text-decoration: none;
  transform: translateY(-200%);
}
.skip-link:focus,
.skip-link:focus-visible {
  transform: none;
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}
/* el-main 只是程序化聚焦的落点，不画描边 */
.main:focus {
  outline: none;
}
/* 手机扫码核销时窄屏打开：收起侧栏，只留顶栏和内容 */
@media (max-width: 768px) {
  .aside {
    display: none;
  }
  /* 顶栏左右边距跟内容区一起收到 12px */
  .header {
    --glass-navbar-padding: 0 12px;
  }
  :deep(.el-main) {
    padding: 12px;
  }
  .user {
    gap: 8px;
  }
  .user-name {
    max-width: 96px;
  }
}
</style>

<style>
/* 抽屉 teleport 到 body，scoped 选择器够不到，这里用全局类名；Brand / 菜单沿用侧栏的间距 */
.nav-drawer .el-drawer__header {
  margin-bottom: 0;
}
.nav-drawer .el-drawer__body {
  padding: 0;
}
</style>
