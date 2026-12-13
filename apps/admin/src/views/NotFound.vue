<template>
  <!-- 地址输错 / 旧链接失效时的落地页，不再静默跳回登录 -->
  <div class="nf">
    <section class="panel" aria-labelledby="nf-title">
      <span class="icon" aria-hidden="true">
        <el-icon :size="28"><Compass /></el-icon>
      </span>
      <p class="code">404</p>
      <h1 id="nf-title" class="title">页面不存在</h1>
      <p class="desc">地址可能输错了，或者这个页面已经下线。</p>
      <el-button type="primary" size="large" @click="goHome">返回首页</el-button>
    </section>
  </div>
</template>

<script setup>
import { Compass } from '@element-plus/icons-vue';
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
/* 玻璃卡片：圆角 20px，与 el-card 同一档 */
.panel {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  max-width: 400px;
  padding: 40px 32px;
  box-sizing: border-box;
  text-align: center;
  background: var(--glass-bg);
  border: 1px solid var(--glass-border);
  border-radius: 20px;
  box-shadow: var(--glass-shadow);
  -webkit-backdrop-filter: var(--glass-blur);
  backdrop-filter: var(--glass-blur);
}
.icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  border-radius: 50%;
  color: var(--glass-accent-text);
  background: var(--glass-accent-fill);
}
.code {
  margin: 16px 0 0;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 2px;
  color: var(--el-text-color-secondary);
  font-variant-numeric: tabular-nums;
}
.title {
  margin: 4px 0 0;
  font-size: 20px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}
.desc {
  margin: 8px 0 24px;
  font-size: 14px;
  line-height: 22px;
  color: var(--el-text-color-secondary);
}
</style>
