<template>
  <!-- 地址输错 / 旧链接失效时的落地页，不再静默跳回登录 -->
  <div class="nf">
    <el-result icon="warning" title="页面不存在" sub-title="地址可能输错了，或者这个页面已经下线">
      <template #extra>
        <el-button type="primary" size="large" @click="goHome">返回首页</el-button>
      </template>
    </el-result>
  </div>
</template>

<script setup>
import { useRouter } from 'vue-router';
import { store } from '../store.js';

const router = useRouter();

function goHome() {
  const role = store.account?.role;
  router.replace(role === 'admin' ? '/admin' : role === 'merchant' ? '/merchant' : '/merchant/login');
}
</script>

<style scoped>
.nf {
  min-height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  box-sizing: border-box;
}
</style>
