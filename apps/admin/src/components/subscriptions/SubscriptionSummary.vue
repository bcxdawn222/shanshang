<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { beijingDay, getEffect, getSubscriptions, yuan, type EffectReport } from '../../subscriptionApi.ts';
const router = useRouter();
const report = ref<EffectReport>(), ready = ref(false), loading = ref(false), error = ref('');
let seq = 0;
let disposed = false;
async function load() {
  if (loading.value) return;
  const ticket = ++seq;
  loading.value = true;
  error.value = '';
  try {
    const list = await getSubscriptions();
    if (disposed || ticket !== seq) return;
    const item = list.find(s => s.startDay <= beijingDay()) ?? list.at(-1);
    const next = item ? await getEffect(item.id) : undefined;
    if (disposed || ticket !== seq) return;
    report.value = next;
    ready.value = true;
  } catch (err) {
    if (disposed || ticket !== seq) return;
    report.value = undefined;
    error.value = err instanceof Error ? err.message : '订阅摘要加载失败';
  } finally {
    if (!disposed && ticket === seq) loading.value = false;
  }
}
onMounted(load);
onBeforeUnmount(() => { disposed = true; seq += 1; });
</script>
<template>
  <section class="subscription-overview" aria-label="订阅效果摘要">
    <div><strong>订阅效果</strong>
      <p v-if="error" role="alert">{{ error }} <el-button link :loading="loading" @click="load">重试</el-button></p>
      <p v-else-if="loading && !report">正在加载订阅成本</p>
      <p v-else-if="report">订阅剩余 {{ yuan(report.cost.remainingFen) }} · 剩余 {{ report.cost.remainingDays }} 天 ·
        所选完整日曝光 {{ report.totals.impressions ?? '未采集' }}</p>
      <p v-else>{{ ready ? '尚未录入订阅成本' : '正在加载订阅成本' }}</p></div>
    <el-button link type="primary" class="subscription-action"
      @click="router.push({ path: '/merchant/stats', query: { view: 'subscription' } })">
      {{ report ? '查看效果' : '录入与查看' }}
    </el-button>
  </section>
</template>
<style scoped>
.subscription-overview { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; border-block: 1px solid var(--glass-edge); padding: 20px 0; margin-bottom: 24px; }
strong { font-size: 14px; font-weight: 500; }p { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.8; margin: 8px 0 0; }
.subscription-overview .subscription-action.el-button.is-link { min-height: 44px; padding: 0 8px; }
</style>
