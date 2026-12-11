<template>
  <div class="brand">
    <!-- 未配置 logoUrl 时用默认 S 图标（ACC-05，public/logo.png，从品牌图裁出，不含英文字标） -->
    <img :src="mediaUrl(store.settings.logoUrl) || DEFAULT_LOGO" alt="" class="logo" />
    <span class="name">{{ (store.edition.uiMode === 'overseas' || route.path === '/admin/overseas-settings') && store.settings.platformName === '闪裳Live' ? at('闪裳Live', 'Shanshang Live') : store.settings.platformName }}</span>
  </div>
</template>

<script setup>
import { useRoute } from 'vue-router';
import { mediaUrl } from '../api.js';
import { at } from '../i18n';
import { store } from '../store.js';

const route = useRoute();
const DEFAULT_LOGO = `${import.meta.env.BASE_URL}logo.png`;
</script>

<style scoped>
.brand {
  display: flex;
  align-items: center;
  gap: 8px;
}
.logo {
  width: 32px;
  height: 32px;
  object-fit: contain;
}
.name {
  font-weight: 600;
  font-size: 18px;
  letter-spacing: 1px;
}
</style>
