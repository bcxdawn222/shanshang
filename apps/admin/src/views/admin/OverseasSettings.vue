<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { at, overseasError } from '../../i18n';
import { adminBoostConfig, overseasSettings, type AdminBoostConfig, type OverseasSettings, type BoostConfigInput } from '../../api/overseas';
import { providerLabel, type PaymentProviderId, type UiMode } from '../../api/contracts';
import { loadMe } from '../../store.js';
const settings = ref<OverseasSettings | null>(null), boost = ref<AdminBoostConfig | null>(null);
const loading = ref(false), saving = ref(false), boostSaving = ref(false), error = ref('');
const siteMode = ref<UiMode | ''>('');
const form = reactive<{ garmentConfirmMode: 'auto' | 'manual'; overseasTrainMinMinutes: number; overseasTrainMaxMinutes: number; lowPointsWarnThreshold: number }>({ garmentConfirmMode: 'auto', overseasTrainMinMinutes: 20, overseasTrainMaxMinutes: 60, lowPointsWarnThreshold: 350 });
const boostForm = reactive<BoostConfigInput>({ provider: 'unconfigured', priceMinor: null, currency: null, minMinutes: 3, maxMinutes: 5, vendorConfig: {} });
interface VendorRow { id: number; key: string; value: string }
const vendorRows = ref<VendorRow[]>([]);
const providerIds: (PaymentProviderId | 'unconfigured')[] = ['unconfigured', 'wechat', 'overseas_gateway', 'factory_qr', 'mock'];
let rowId = 0;
async function load() {
  loading.value = true; error.value = '';
  try {
    const [site, training] = await Promise.all([overseasSettings(), adminBoostConfig()]);
    settings.value = site; boost.value = training; siteMode.value = site.adminUiMode ?? '';
    Object.assign(form, { garmentConfirmMode: site.garmentConfirmMode, overseasTrainMinMinutes: site.overseasTrainMinMinutes,
      overseasTrainMaxMinutes: site.overseasTrainMaxMinutes, lowPointsWarnThreshold: site.lowPointsWarnThreshold });
    Object.assign(boostForm, { provider: training.provider, priceMinor: training.priceMinor, currency: training.currency,
      minMinutes: training.minMinutes, maxMinutes: training.maxMinutes });
    vendorRows.value = Object.entries(training.vendorConfig).map(([key, value]) => ({ id: ++rowId, key, value }));
  } catch (e) { error.value = overseasError(e); }
  finally { loading.value = false; }
}
async function saveSite() {
  if (saving.value) return;
  if (![form.overseasTrainMinMinutes, form.overseasTrainMaxMinutes].every(n => Number.isInteger(n) && n >= 1 && n <= 240) ||
    form.overseasTrainMinMinutes > form.overseasTrainMaxMinutes || !Number.isFinite(form.lowPointsWarnThreshold) || form.lowPointsWarnThreshold < 0 || form.lowPointsWarnThreshold > 100000) {
    ElMessage.warning(at('请检查训练窗口（1–240 分钟且下限不大于上限）及预警线（0–100000）', 'Check the training window (1–240 minutes, minimum ≤ maximum) and threshold (0–100000).')); return;
  }
  saving.value = true;
  try { settings.value = await overseasSettings({ ...form, adminUiMode: siteMode.value || null }); await loadMe(); ElMessage.success(at('站点配置已保存', 'Site settings saved')); }
  catch (e) { ElMessage.error(overseasError(e)); }
  finally { saving.value = false; }
}
async function saveBoost() {
  if (boostSaving.value) return;
  const { minMinutes, maxMinutes, priceMinor, provider } = boostForm;
  const currency = boostForm.currency?.trim().toUpperCase() || null;
  if (![minMinutes, maxMinutes].every(n => Number.isInteger(n) && n >= 1 && n <= 60) || minMinutes > maxMinutes ||
    (priceMinor !== null && (!Number.isInteger(priceMinor) || priceMinor < 1 || priceMinor > 100000000)) ||
    (currency !== null && !/^[A-Z]{3}$/.test(currency)) || (provider === 'wechat' && currency !== 'CNY')) {
    ElMessage.warning(at('请检查价格、币种及加速时间区间；微信支付只支持 CNY', 'Check price, currency and training window. WeChat Pay supports CNY only.')); return;
  }
  const vendorConfig: Record<string, string> = {};
  for (const row of vendorRows.value) {
    if (!/^[A-Za-z0-9_]{1,40}$/.test(row.key) || row.value.length > 500 || Object.hasOwn(vendorConfig, row.key)) {
      ElMessage.warning(at('厂家参数键须唯一且仅含字母、数字、下划线（最多 40 位），值最多 500 字', 'Use unique parameter keys with letters, digits or underscores (max 40); values max 500 characters.')); return;
    }
    vendorConfig[row.key] = row.value;
  }
  boostSaving.value = true;
  try { boost.value = await adminBoostConfig({ ...boostForm, currency, vendorConfig }); ElMessage.success(at('加速配置已保存', 'Fast-track settings saved')); }
  catch (e) { ElMessage.error(overseasError(e)); }
  finally { boostSaving.value = false; }
}
onMounted(load);
</script>
<template>
  <section v-loading="loading" class="overseas-settings">
    <header><h1>{{ at('海外与加速配置', 'Overseas & Fast-Track Settings') }}</h1><el-button :loading="loading" @click="load">{{ at('刷新', 'Refresh') }}</el-button></header>
    <el-alert v-if="error" type="error" :title="overseasError(error)" :closable="false" />
    <el-card v-if="settings" shadow="never"><template #header>{{ at('站点与训练', 'Site & training') }}</template>
      <el-form label-position="top" class="settings-grid" @submit.prevent="saveSite">
        <el-form-item :label="at('站点模式', 'Site mode')"><el-select v-model="siteMode" :empty-values="[null, undefined]"><el-option value="" :label="at('跟随环境变量', 'Follow environment')" /><el-option value="domestic" :label="at('国内', 'Domestic')" /><el-option value="overseas" :label="at('海外', 'Overseas')" /></el-select></el-form-item>
        <el-form-item :label="at('海外新上传确认模式', 'Confirmation for new overseas uploads')"><el-select v-model="form.garmentConfirmMode"><el-option value="auto" :label="at('自动', 'Automatic')" /><el-option value="manual" :label="at('手动', 'Manual')" /></el-select></el-form-item>
        <el-form-item :label="at('普通训练最短分钟数', 'Minimum training minutes')"><el-input-number v-model="form.overseasTrainMinMinutes" :min="1" :max="240" :precision="0" /></el-form-item>
        <el-form-item :label="at('普通训练最长分钟数', 'Maximum training minutes')"><el-input-number v-model="form.overseasTrainMaxMinutes" :min="1" :max="240" :precision="0" /></el-form-item>
        <el-form-item :label="at('低积分预警线（0 关闭）', 'Low-point threshold (0 disables)')"><el-input-number v-model="form.lowPointsWarnThreshold" :min="0" :max="100000" :precision="2" /></el-form-item>
        <p>{{ at('环境默认 / 当前生效', 'Environment default / Effective mode') }}: {{ settings.envDefaultUiMode }} / {{ settings.siteUiMode }}</p>
        <el-button type="primary" native-type="submit" :loading="saving">{{ at('保存站点配置', 'Save site settings') }}</el-button>
      </el-form>
    </el-card>
    <el-card v-if="boost" shadow="never"><template #header>{{ at('加速训练付费服务', 'Paid fast-track training') }}</template>
      <el-form label-position="top" class="settings-grid" @submit.prevent="saveBoost">
        <el-form-item :label="at('支付通道', 'Payment provider')"><el-select v-model="boostForm.provider"><el-option v-for="provider in providerIds" :key="provider" :value="provider" :label="providerLabel(provider)" /></el-select></el-form-item>
        <el-form-item :label="at('每件价格（最小货币单位，留空待配置）', 'Price per garment (minor units; leave blank if pending)')"><el-input-number v-model="boostForm.priceMinor" :min="1" :max="100000000" :precision="0" :value-on-clear="null" /></el-form-item>
        <el-form-item :label="at('币种（如 USD / CNY）', 'Currency (e.g. USD / CNY)')"><el-input v-model="boostForm.currency" maxlength="3" clearable /></el-form-item>
        <el-form-item :label="at('加速最短分钟数', 'Fast-track minimum minutes')"><el-input-number v-model="boostForm.minMinutes" :min="1" :max="60" :precision="0" /></el-form-item>
        <el-form-item :label="at('加速最长分钟数', 'Fast-track maximum minutes')"><el-input-number v-model="boostForm.maxMinutes" :min="1" :max="60" :precision="0" /></el-form-item>
        <p>{{ at('默认 3–5 分钟；留空价格不会启用真实付款。', 'Default: 3–5 minutes. A blank price does not enable real payments.') }}</p>
        <div class="vendor-params"><h3>{{ at('厂家非密钥参数', 'Vendor parameters (non-secret)') }}</h3><p>{{ at('仅填写非敏感参数，不在此保存任何密钥。', 'Non-sensitive values only. Do not store any secrets here.') }}</p>
          <div v-for="row in vendorRows" :key="row.id" class="vendor-row"><el-input v-model="row.key" maxlength="40" :aria-label="at('参数名称', 'Parameter key')" :placeholder="at('参数名称', 'Parameter key')" /><el-input v-model="row.value" maxlength="500" :aria-label="at('参数值', 'Parameter value')" :placeholder="at('参数值', 'Parameter value')" /><el-button @click="vendorRows = vendorRows.filter(item => item.id !== row.id)">{{ at('移除', 'Remove') }}</el-button></div>
          <el-button :disabled="vendorRows.length >= 20" @click="vendorRows.push({ id: ++rowId, key: '', value: '' })">{{ at('添加参数', 'Add parameter') }}</el-button>
        </div>
        <el-button type="primary" native-type="submit" :loading="boostSaving">{{ at('保存加速配置', 'Save fast-track settings') }}</el-button>
      </el-form>
    </el-card>
    <el-card v-if="boost" shadow="never"><template #header>{{ at('支付通道实时状态', 'Live payment provider status') }}</template>
      <el-table :data="boost.providers" :empty-text="at('暂无通道', 'No providers')">
        <el-table-column :label="at('通道', 'Provider')" min-width="170"><template #default="{ row }">{{ providerLabel(row.provider) }}</template></el-table-column>
        <el-table-column :label="at('配置', 'Configured')"><template #default="{ row }">{{ row.configured ? at('完整', 'Complete') : at('待配置', 'Pending') }}</template></el-table-column>
        <el-table-column :label="at('接入', 'Integration')"><template #default="{ row }">{{ row.integrated ? at('已接入', 'Integrated') : at('待厂家接入', 'Vendor integration pending') }}</template></el-table-column>
        <el-table-column :label="at('可下单', 'Enabled')"><template #default="{ row }">{{ row.enabled ? at('是', 'Yes') : at('否', 'No') }}</template></el-table-column>
        <el-table-column :label="at('币种 / 缺少配置项', 'Currencies / Missing keys')" min-width="220"><template #default="{ row }">{{ row.currencies.join(', ') || '—' }} / {{ row.missing.join(', ') || '—' }}</template></el-table-column>
      </el-table>
    </el-card>
  </section>
</template>
<style scoped>
.overseas-settings { display: grid; gap: 20px; }header { display: flex; justify-content: space-between; align-items: center; gap: 16px; }h1 { font-size: 24px; margin: 0; }
.settings-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px 24px; }.el-form-item { margin: 0; }.el-select { width: 100%; }.vendor-params { grid-column: 1 / -1; }
.vendor-row { display: grid; grid-template-columns: 1fr 2fr auto; gap: 12px; margin-bottom: 12px; }p { color: var(--el-text-color-secondary); font-size: 14px; }
@media (max-width: 680px) { .settings-grid { grid-template-columns: 1fr; }.vendor-row { grid-template-columns: 1fr; } }
</style>
