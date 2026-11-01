<template>
  <!-- 列表加载失败：与“暂无数据”区分开，给出原因并可重试 -->
  <div class="load-error" role="alert">
    <span class="icon" aria-hidden="true">
      <el-icon :size="22"><WarningFilled /></el-icon>
    </span>
    <p class="title">加载失败</p>
    <p class="desc">{{ message || '网络不太稳定，请稍后重试' }}</p>
    <el-button type="primary" :icon="Refresh" :loading="loading" @click="emit('retry')">重试</el-button>
  </div>
</template>

<script setup>
import { Refresh, WarningFilled } from '@element-plus/icons-vue';

defineProps({
  message: { type: String, default: '' },
  loading: { type: Boolean, default: false },
});
const emit = defineEmits(['retry']);
</script>

<style scoped>
/* 内嵌状态面板：圆角 12px（见 glass.css 圆角刻度），虚线边框与正常表格区分 */
.load-error {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 40px 24px;
  text-align: center;
  border: 1px dashed var(--el-border-color-light);
  border-radius: 12px;
  background: var(--glass-bg);
}
.icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  margin-bottom: 12px;
  border-radius: 50%;
  color: var(--el-color-danger);
  background: var(--el-color-danger-light-9);
}
.title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}
.desc {
  max-width: 360px;
  margin: 4px 0 16px;
  font-size: 13px;
  line-height: 20px;
  color: var(--el-text-color-secondary);
  word-break: break-word;
}
</style>
