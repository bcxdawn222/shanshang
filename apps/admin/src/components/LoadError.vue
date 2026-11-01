<template>
  <!-- 列表加载失败：与“暂无数据”区分开，给出原因并可重试 -->
  <el-result icon="error" title="加载失败" :sub-title="message || '请检查网络后重试'" class="load-error">
    <template #extra>
      <el-button type="primary" :loading="loading" @click="emit('retry')">重试</el-button>
    </template>
  </el-result>
</template>

<script setup>
defineProps({
  message: { type: String, default: '' },
  loading: { type: Boolean, default: false },
});
const emit = defineEmits(['retry']);
</script>

<style scoped>
.load-error {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
}
</style>
