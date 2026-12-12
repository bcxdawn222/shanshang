<template>
  <el-dialog :model-value="modelValue" :title="`增值服务 · ${merchantName}`" width="640px" @close="emit('update:modelValue', false)">
    <el-alert v-if="data && !data.gate" type="warning" :closable="false" show-icon class="gate"
      title="全站「功能收起」现在是关着的：所有商家都能看到完整菜单，这里的开通暂时不影响商家后台显示。提速包照常生效。" />
    <p class="muted">线下收到钱后在这里开通。可以选到期日，到期自动关；不选就是长期有效。每次开通、关闭都记操作日志。</p>
    <LoadError v-if="error" :message="error" :loading="loading" @retry="load" />
    <el-table v-else v-loading="loading" :data="data?.items ?? []" border>
      <el-table-column label="服务" min-width="170">
        <template #default="{ row }">
          <div class="name">{{ row.label }}<span v-if="row.price" class="price">{{ row.price }}</span></div>
          <div class="muted small">{{ row.desc }}</div>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="130" align="center">
        <template #default="{ row }">
          <el-tag v-if="row.owned" type="success" disable-transitions>已开通</el-tag>
          <el-tag v-else-if="row.expired" type="warning" disable-transitions>已到期</el-tag>
          <el-tag v-else type="info" disable-transitions>未开通</el-tag>
          <div v-if="row.owned" class="muted small">{{ row.expiresAt ? `至 ${fmtDate(row.expiresAt)}` : '长期' }}</div>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="230">
        <template #default="{ row }">
          <div class="ops">
            <el-date-picker v-model="until[row.key]" type="date" value-format="YYYY-MM-DD" placeholder="长期有效" size="small"
              :disabled-date="(d: Date) => d.getTime() < Date.now() - 86_400_000" style="width: 130px" :aria-label="`${row.label} 到期日`" />
            <el-button size="small" type="primary" :loading="busy === row.key" :disabled="busy !== ''" @click="open(row)">
              {{ row.owned ? '改期' : '开通' }}
            </el-button>
            <el-button v-if="row.owned" size="small" type="danger" plain :loading="busy === row.key" :disabled="busy !== ''" @click="close(row)">
              关闭
            </el-button>
          </div>
        </template>
      </el-table-column>
    </el-table>
  </el-dialog>
</template>

<script setup lang="ts">
// 总后台给商家开通 / 关闭增值服务；开通前二次确认
import { computed, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import LoadError from '../LoadError.vue';
import { adminFeatures, adminSetFeature, type FeatureItem, type FeatureStates } from '../../api/features';

const props = defineProps<{ modelValue: boolean; merchant: { id: number; username?: string; merchant?: { brandName?: string } } | null }>();
const emit = defineEmits<{ 'update:modelValue': [boolean] }>();

const merchantName = computed(() => props.merchant?.merchant?.brandName || props.merchant?.username || '');
const data = ref<FeatureStates | null>(null);
const loading = ref(false);
const error = ref('');
const busy = ref('');
const until = reactive<Record<string, string | null>>({});
const fmtDate = (ms: number) => new Date(ms + 8 * 3600_000 - 1).toISOString().slice(0, 10);
// 到期日当天结束（北京时间 24:00）才到期
const endOfDay = (day: string) => Date.parse(`${day}T00:00:00+08:00`) + 86_400_000;
const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

function fill(next: FeatureStates) {
  data.value = next;
  for (const i of next.items) until[i.key] = i.owned && i.expiresAt ? fmtDate(i.expiresAt) : null;
}

async function load() {
  if (!props.merchant) return;
  loading.value = true;
  try {
    fill(await adminFeatures(props.merchant.id));
    error.value = '';
  } catch (e) {
    error.value = errText(e, '加载失败');
  } finally {
    loading.value = false;
  }
}

async function save(row: FeatureItem, enabled: boolean) {
  if (!props.merchant) return;
  const day = until[row.key];
  const expiresAt = enabled && day ? endOfDay(day) : null;
  const text = enabled
    ? `给「${merchantName.value}」${row.owned ? '把' : '开通'}「${row.label}」${row.owned ? '改为' : '，'}${day ? `有效期到 ${day}` : '长期有效'}？`
    : `关闭「${merchantName.value}」的「${row.label}」？关闭后商家马上用不了。`;
  const ok = await ElMessageBox.confirm(text, enabled ? '确认开通' : '确认关闭', { type: enabled ? 'info' : 'warning' })
    .then(() => true, () => false);
  if (!ok) return;
  busy.value = row.key;
  try {
    fill(await adminSetFeature(props.merchant.id, row.key, { enabled, expiresAt }));
    ElMessage.success(enabled ? '已开通' : '已关闭');
  } catch (e) {
    ElMessage.error(errText(e, '保存失败'));
  } finally {
    busy.value = '';
  }
}
const open = (row: FeatureItem) => save(row, true);
const close = (row: FeatureItem) => save(row, false);

watch(() => [props.modelValue, props.merchant?.id] as const, ([v]) => {
  if (v) void load();
  else data.value = null;
}, { immediate: true });
</script>

<style scoped>
.gate { margin-bottom: 12px; }
.muted { margin: 0 0 12px; font-size: 12px; color: var(--el-text-color-secondary); }
.small { margin: 2px 0 0; line-height: 1.5; }
.name { font-weight: 600; }
.price { margin-left: 8px; font-weight: 400; font-size: 12px; color: var(--el-color-primary); }
.ops { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.ops .el-button + .el-button { margin-left: 0; }
</style>
