<template>
  <div class="brand">
    <!-- 总后台 / 海外版：平台标志和平台名（ACC-05，未配置 logoUrl 时用默认 S 图标 public/logo.png）
         国内商家后台：商家自己的标志和显示名称，没上传标志就只显示名称；商家登录 / 注册页还没有商家的牌子，显示系统名称「AI智能试衣镜后台系统」 -->
    <img v-if="logo" :src="logo" alt="" class="logo" />
    <span class="name" :title="name">{{ name }}</span>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { mediaUrl } from '../api.js';
import { at } from '../i18n';
import { store } from '../store.js';

const route = useRoute();
const DEFAULT_LOGO = `${import.meta.env.BASE_URL}logo.png`;

// 国内商家这一侧：已登录看角色；没登录（登录 / 注册页）看路径
const merchantSide = computed(() => {
  if (store.edition.uiMode === 'overseas') return false;
  const role = store.account?.role;
  return role ? role === 'merchant' : route.path.startsWith('/merchant');
});

const logo = computed(() =>
  merchantSide.value ? mediaUrl(store.account?.merchant?.logoUrl) || '' : mediaUrl(store.settings.logoUrl) || DEFAULT_LOGO,
);

const name = computed(() => {
  if (merchantSide.value) {
    const a = store.account;
    return a ? a.nickname || a.merchant?.brandName || a.username : at('AI智能试衣镜后台系统', 'AI Smart Fitting Mirror Console');
  }
  return (store.edition.uiMode === 'overseas' || route.path === '/admin/overseas-settings') && store.settings.platformName === '闪裳Live'
    ? at('闪裳Live', 'Shanshang Live')
    : store.settings.platformName;
});
</script>

<style scoped>
.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.logo {
  width: 32px;
  height: 32px;
  flex: none;
  object-fit: contain;
}
.name {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-weight: 600;
  font-size: 18px;
  letter-spacing: 1px;
}
</style>
