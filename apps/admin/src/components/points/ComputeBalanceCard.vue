<template>
  <el-card shadow="never">
    <LoadError v-if="error" :message="error" :loading="loading" @retry="load(true)" />
    <div v-else v-loading="loading">
      <el-alert v-if="info && !info.configured" type="info" :closable="false" title="服务端未配置实时渲染密钥，无法查询算力余额" />
      <template v-else-if="info && info.balance !== null">
        <div class="balance-row">
          <div>
            <div class="muted">算力账户当前积分余额</div>
            <div class="balance" :class="{ danger: info.lowAlert }">{{ info.balance.toLocaleString() }}</div>
            <div class="muted">约可试穿 {{ estimate }}（按约 70 积分/分钟估算，实际随画质和模式变化）</div>
            <div class="muted">查询时间 {{ checkedText }}</div>
          </div>
          <el-button :loading="loading" @click="load(true)">刷新</el-button>
        </div>
        <el-alert v-if="info.lowAlert" class="low" type="warning" show-icon :closable="false"
          title="余额已低于提醒阈值，请尽快充值算力，余额用完后所有设备都无法试穿" />
      </template>
      <el-form label-width="130px" class="form" @submit.prevent="save">
        <el-form-item label="低余额弹窗阈值">
          <el-input-number v-model="threshold" :min="0" :max="100000000" :step="1000" :precision="0" />
          <span class="unit">积分；余额不高于此值时总后台弹窗提醒（30 分钟内不重复），填 0 关闭</span>
        </el-form-item>
        <el-form-item>
          <el-button type="primary" native-type="submit" :loading="saving" :disabled="threshold === saved">保存</el-button>
        </el-form-item>
      </el-form>
      <p class="muted">这里只读查询余额，不会扣积分，也不会自动充值。</p>
    </div>
  </el-card>
</template>

<script setup>
import { ElMessage } from 'element-plus';
import { computed, onMounted, ref } from 'vue';
import { getComputeBalance, saveComputeAlert } from '../../api/compute';
import LoadError from '../LoadError.vue';

const info = ref(null);
const loading = ref(false);
const saving = ref(false);
const error = ref('');
const threshold = ref(5000);
const saved = ref(5000);

const estimate = computed(() => {
  const minutes = Math.max(0, Math.floor((info.value?.balance ?? 0) / 70));
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return h ? `${h} 小时 ${m} 分钟` : `${m} 分钟`;
});
const checkedText = computed(() => (info.value?.checkedAt ? new Date(info.value.checkedAt).toLocaleString('zh-CN', { hour12: false }) : '-'));

async function load(refresh = false) {
  if (loading.value) return;
  loading.value = true;
  try {
    const value = await getComputeBalance(refresh);
    info.value = value;
    if (threshold.value === saved.value) threshold.value = value.warnThreshold;
    saved.value = value.warnThreshold;
    error.value = '';
  } catch (e) {
    error.value = e.message || '查询失败';
  } finally {
    loading.value = false;
  }
}

async function save() {
  if (saving.value) return;
  saving.value = true;
  try {
    saved.value = await saveComputeAlert(threshold.value);
    threshold.value = saved.value;
    ElMessage.success('已保存');
    await load();
  } catch (e) {
    ElMessage.error(e.message || '保存失败');
  } finally {
    saving.value = false;
  }
}

onMounted(() => load());
</script>

<style scoped>
.balance-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
.balance { font-size: 32px; font-weight: 600; font-variant-numeric: tabular-nums; margin: 4px 0; }
.danger { color: var(--el-color-danger); }
.low { margin-top: 12px; }
.form { margin-top: 20px; }
.unit { margin-left: 8px; color: var(--el-text-color-secondary); }
.muted { color: var(--el-text-color-secondary); font-size: 13px; }
</style>
