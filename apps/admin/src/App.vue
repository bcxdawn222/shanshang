<template>
  <el-config-provider :locale="elLocale">
    <router-view />
  </el-config-provider>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import en from 'element-plus/es/locale/lang/en';
import { adminLocale } from './i18n.ts';

const elLocale = computed(() => (adminLocale.value === 'en' ? en : zhCn));
</script>
