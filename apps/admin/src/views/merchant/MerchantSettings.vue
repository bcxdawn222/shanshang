<script setup lang="ts">
import { ArrowRight, ChatDotRound, Coin, EditPen, Key, Phone, Present, Sunny } from '@element-plus/icons-vue';
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { getMerchantPoints } from '../../merchantApi';
import { merchantTheme, setMerchantTheme } from '../../theme.js';

const router = useRouter();
// 被代付商家没有充值入口，菜单显示为「试穿消耗」
const sponsored = ref(false);
onMounted(async () => {
  try { sponsored.value = (await getMerchantPoints()).sponsored; }
  catch (error) { console.warn('[settings] 无法读取积分结算方式', error); }
});
const groups = computed(() => [
  { title: '账号与积分', items: [
    { title: '修改昵称与店铺资料', icon: EditPen, path: '/merchant/profile' },
    { title: '修改密码', icon: Key, path: '/merchant/password' },
    { title: sponsored.value ? '试穿消耗' : '积分充值与流水', icon: Coin, path: '/merchant/points' },
  ] },
  { title: '服务与支持', items: [
    { title: '留言反馈', icon: ChatDotRound, path: '/merchant/feedback' },
    { title: '打赏作者', icon: Present, path: '/merchant/tip' },
    { title: '帮助 / 联系我们', icon: Phone, path: '/merchant/contact' },
  ] },
]);
function changeTheme(value: boolean) {
  setMerchantTheme(value ? 'dark' : 'light');
}
</script>

<template>
  <div class="merchant-settings">
    <section v-for="group in groups" :key="group.title" class="settings-group">
      <h2>{{ group.title }}</h2>
      <button v-for="item in group.items" :key="item.path" class="settings-link" @click="router.push(item.path)">
        <el-icon><component :is="item.icon" /></el-icon>
        <span>{{ item.title }}</span>
        <el-icon class="settings-arrow"><ArrowRight /></el-icon>
      </button>
    </section>
    <section class="settings-group">
      <h2>显示偏好</h2>
      <div class="settings-theme">
        <el-icon><Sunny /></el-icon><label for="merchant-dark-mode">深色模式</label>
        <el-switch id="merchant-dark-mode" :model-value="merchantTheme === 'dark'" aria-label="设置深色模式"
          @change="changeTheme" />
      </div>
    </section>
  </div>
</template>

<style scoped>
.merchant-settings { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); min-height: 420px; }
.settings-group { padding: 16px 24px; border-right: 1px solid var(--el-border-color-light); }
.settings-group:last-child { border-right: 0; }
h2 { font-size: 14px; font-weight: 500; color: var(--el-text-color-secondary); margin: 0 0 20px; }
.settings-link, .settings-theme { width: 100%; min-height: 64px; display: flex; align-items: center; gap: 12px; }
.settings-link { border: 0; border-bottom: 1px solid var(--el-border-color-light); background: transparent;
  color: var(--el-text-color-primary); cursor: pointer; font: inherit; text-align: left; padding: 12px 0; }
.settings-link span { overflow-wrap: anywhere; }
.settings-link:hover { color: var(--el-color-primary); }
.settings-link:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 4px; }
.settings-arrow { margin-left: auto; flex: none; color: var(--el-text-color-secondary); }
.settings-theme .el-switch { margin-left: auto; }
@media (max-width: 1050px) { .merchant-settings { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .settings-group { border: 0; } }
@media (max-width: 600px) { .merchant-settings { grid-template-columns: minmax(0, 1fr); }
  .settings-group { padding: 16px 0; } }
</style>
