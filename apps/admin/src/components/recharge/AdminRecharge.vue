<template>
  <section>
    <el-alert v-if="error" type="error" :title="error" :closable="false" />
    <div class="payment-status">
      <el-tag :type="payment?.configured && payment.enabled ? 'success' : 'warning'">
        {{ payment?.configured ? payment.enabled ? '微信支付已启用' : '微信支付已配置，未开放下单' : '微信支付尚未接入' }}
      </el-tag>
      <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
      <el-button :disabled="!payment?.configured" :loading="reconciling" @click="runReconcile">长尾补单对账</el-button>
      <p v-if="payment && payment.missing.length" class="muted missing">待配置：{{ payment.missing.join('、') }}</p>
    </div>
    <el-tabs v-model="tab">
      <el-tab-pane label="充值订单" name="orders"><Orders admin :merchants="merchants" /></el-tab-pane>
      <el-tab-pane label="算力充值套餐" name="packages">
        <div class="actions"><span>39元 / 小时，60积分 / 小时</span><small>海外套餐可独立设置币种、金额与积分</small><el-button :icon="Plus" @click="addPackage">新增套餐</el-button></div>
        <el-table :data="packages" border class="table-fit" style="--table-fit-max: 1200px">
          <el-table-column label="编号" width="150"><template #default="{ row }"><el-input v-model="row.id" maxlength="40" aria-label="充值套餐编号" /></template></el-table-column>
          <el-table-column label="名称" min-width="160"><template #default="{ row }"><el-input v-model="row.name" maxlength="80" aria-label="充值套餐名称" /></template></el-table-column>
          <el-table-column label="支付通道" width="170"><template #default="{ row }"><el-select :model-value="row.provider ?? 'wechat'" @update:model-value="setProvider(row, $event)"><el-option v-for="provider in providers" :key="provider" :value="provider" :label="providerLabel(provider)" /></el-select></template></el-table-column>
          <el-table-column label="币种" width="110"><template #default="{ row }"><el-input v-model="row.currency" placeholder="CNY" maxlength="3" /></template></el-table-column>
          <el-table-column label="金额（最小货币单位）" width="190"><template #default="{ row }"><span v-if="locked(row)">{{ money(row.amountFen) }} CNY</span><el-input-number v-else v-model="row.amountFen" :min="1" :precision="0" /></template></el-table-column>
          <el-table-column label="小时" width="170"><template #default="{ row }">
            <el-input-number v-if="locked(row)" :model-value="row.pointsMilli / 60000" :min="1" :max="1000" :precision="0" aria-label="算力小时数"
              @update:model-value="(hours: number | undefined) => setHours(row, hours)" />
            <el-input-number v-else :model-value="row.pointsMilli / 1000" :min="0.001" :precision="3" aria-label="积分" @update:model-value="(points: number | undefined) => { if (points) row.pointsMilli = Math.round(points * 1000); }" />
          </template></el-table-column>
          <el-table-column label="启用" width="90"><template #default="{ row }"><el-switch v-model="row.enabled" aria-label="启用算力套餐" /></template></el-table-column>
          <el-table-column label="操作" width="80"><template #default="{ $index }">
            <el-tooltip content="删除套餐"><el-button :icon="Delete" circle aria-label="删除套餐" @click="packages.splice($index, 1)" /></el-tooltip>
          </template></el-table-column>
        </el-table>
        <el-button class="save" :icon="Check" type="primary" :disabled="loading || !loaded" :loading="saving" @click="savePackages">保存算力套餐</el-button>
      </el-tab-pane>
      <el-tab-pane label="商业套餐与商家" name="plans">
        <div class="actions">
          <el-radio-group v-model="family"><el-radio-button value="park">园区版</el-radio-button><el-radio-button value="standard">标准 / PRO / 团购版</el-radio-button></el-radio-group>
          <el-button :icon="Plus" @click="editor?.edit()">新增商业套餐</el-button>
        </div>
        <el-table :data="visiblePlans" border stripe>
          <el-table-column prop="name" label="套餐" min-width="150" show-overflow-tooltip />
          <el-table-column v-for="[key, label] in feeFields" :key="key" :prop="key" :label="label" min-width="135" show-overflow-tooltip />
          <el-table-column label="赠送规则" min-width="220"><template #default="{ row }">
            <div>{{ row.giftRule || '未注明' }}</div><el-tag size="small" :type="row.giftStatus === 'draft' ? 'warning' : 'info'">{{ row.giftStatus === 'draft' ? '草稿' : '已记录，待发放' }}</el-tag>
          </template></el-table-column>
          <el-table-column label="状态" width="90"><template #default="{ row }"><el-tag :type="row.enabled ? 'success' : 'info'">{{ row.enabled ? '可指定' : '未启用' }}</el-tag></template></el-table-column>
          <el-table-column label="操作" width="80" fixed="right"><template #default="{ row }"><el-button :icon="Edit" link type="primary" @click="editor?.edit(row)">编辑</el-button></template></el-table-column>
        </el-table>
        <h3>商家套餐</h3>
        <div class="assignment">
          <el-select v-model="merchantId" clearable filterable :disabled="assigning" placeholder="选择商家" aria-label="选择商家" @change="readAssignment">
            <el-option v-for="m in merchants" :key="m.merchantId" :value="m.merchantId" :label="`${m.brandName}（${m.username}）`" />
          </el-select>
          <el-select v-model="planId" clearable filterable :disabled="!merchantId || assigning || readingAssignment" placeholder="未指定商业套餐" aria-label="指定商业套餐">
            <el-option v-for="p in plans" :key="p.id" :value="p.id" :label="`${p.family === 'park' ? '园区' : '标准/PRO/团购'} · ${p.name}${p.enabled ? '' : '（未启用）'}`" :disabled="!p.enabled" />
          </el-select>
          <el-button :icon="Check" type="primary" :disabled="!merchantId || readingAssignment || !assignmentLoaded" :loading="assigning" @click="assign">保存指定</el-button>
        </div>
        <el-alert v-if="selectedPlan" :title="`当前已指定：${selectedPlan.name}；赠送规则：${selectedPlan.giftRule || '未注明'}`" type="info" :closable="false" />
      </el-tab-pane>
    </el-tabs>
    <PlanEditor ref="editor" :existing-ids="plans.map(p => p.id)" @saved="load" />
  </section>
</template>
<script setup lang="ts">
import { Check, Delete, Edit, Plus, Refresh } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api.js';
import { assignedPlan, loadPackages, loadPlans, loadMerchants, paymentStatus, money, errorText,
  type Package, type Plan, type Merchant, type PaymentStatus } from '../../rechargeApi';
import Orders from './Orders.vue';
import PlanEditor from './PlanEditor.vue';
import { providerLabel, type PaymentProviderId } from '../../api/contracts';
import { remember } from '../../composables/useRemember';
const providers: PaymentProviderId[] = ['wechat', 'overseas_gateway', 'factory_qr', 'mock'];
const locked = (pack: Package) => (pack.provider ?? 'wechat') === 'wechat' && (pack.currency ?? 'CNY') === 'CNY';
function setProvider(pack: Package, provider: PaymentProviderId) { pack.provider = provider; if (!pack.currency) pack.currency = 'CNY'; }
const tab = remember('admin.recharge.tab', ref('orders'), ['orders', 'packages', 'plans']),
  family = remember('admin.recharge.family', ref('park'), ['park', 'standard']), error = ref(''), loading = ref(false), loaded = ref(false), saving = ref(false), reconciling = ref(false);
const payment = ref<PaymentStatus | null>(null), packages = ref<Package[]>([]), plans = ref<Plan[]>([]), merchants = ref<Merchant[]>([]);
const editor = ref<InstanceType<typeof PlanEditor>>();
const merchantId = ref<number | ''>(''), planId = ref(''), assigning = ref(false), readingAssignment = ref(false), assignmentLoaded = ref(false);
const selectedPlan = ref<Plan | null>(null);
const visiblePlans = computed(() => plans.value.filter(p => p.family === family.value));
const feeFields = [['softwareFee','软件费'],['deviceFee','设备费'],['advertisingFee','广告费'],['sceneFee','场景费'],['slotRule','格位']] as const;
let loadSeq = 0;
let assignSeq = 0;
async function load() {
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const [s, pk, pl, m] = await Promise.all([paymentStatus(), loadPackages(), loadPlans(), loadMerchants()]);
    if (seq !== loadSeq) return;
    payment.value = s; packages.value = pk.map(pack => ({ ...pack, provider: pack.provider ?? 'wechat', currency: pack.currency ?? 'CNY' })); plans.value = pl; merchants.value = m; error.value = ''; loaded.value = true;
    if (merchantId.value && !assigning.value) void readAssignment();
  } catch (e) { if (seq === loadSeq) error.value = errorText(e); }
  finally { if (seq === loadSeq) loading.value = false; }
}
async function runReconcile() {
  if (reconciling.value) return;
  reconciling.value = true;
  try {
    const res = await api('admin/recharges/reconcile-stale', { method: 'POST' }) as {
      scanned: number; paid: number; closed: number; failed: number;
    };
    ElMessage.success(`长尾对账完成：扫描 ${res.scanned} 笔，补单入账 ${res.paid} 笔，关单 ${res.closed} 笔，失败 ${res.failed} 笔`);
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    reconciling.value = false;
  }
}
function addPackage() { packages.value.push({ id: '', name: '', amountFen: 3900, pointsMilli: 60000, enabled: false, provider: 'wechat', currency: 'CNY' }); }
function setHours(p: Package, hours: number | undefined) {
  if (!hours) return; p.amountFen = hours * 3900; p.pointsMilli = hours * 60000;
}
async function savePackages() {
  if (saving.value) return;
  const seen = new Set<string>();
  for (const p of packages.value) {
    const id = String(p.id ?? '').trim();
    const name = String(p.name ?? '').trim();
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || !name) {
      ElMessage.warning('请填写完整的套餐编号和名称（编号仅支持字母、数字、短横线、下划线）');
      return;
    }
    if (seen.has(id)) {
      ElMessage.warning(`套餐编号「${id}」重复，请修改`);
      return;
    }
    if (!/^[A-Z]{3}$/.test(p.currency ?? 'CNY') || !Number.isSafeInteger(p.amountFen) || p.amountFen <= 0 || !Number.isSafeInteger(p.pointsMilli) || p.pointsMilli <= 0) { ElMessage.warning('请填写三位大写币种及正整数金额、有效积分'); return; }
    seen.add(id);
    p.id = id;
    p.name = name;
  }
  saving.value = true;
  try { await api('admin/points/config', { method: 'PUT', body: { rechargePackages: packages.value.map(p => ({ id: p.id, name: p.name, amountFen: p.amountFen, pointsMilli: p.pointsMilli, enabled: p.enabled, provider: p.provider ?? 'wechat', currency: p.currency ?? 'CNY' })) } }); ElMessage.success('算力充值套餐已保存'); }
  catch (e) { ElMessage.error(errorText(e)); }
  finally { saving.value = false; }
}
async function readAssignment(): Promise<boolean> {
  const seq = ++assignSeq;
  selectedPlan.value = null; planId.value = ''; assignmentLoaded.value = false;
  if (!merchantId.value) { readingAssignment.value = false; return false; }
  const id = merchantId.value;
  readingAssignment.value = true;
  try {
    const p = await assignedPlan(id);
    if (seq === assignSeq && merchantId.value === id) {
      selectedPlan.value = p; planId.value = p?.id ?? ''; assignmentLoaded.value = true;
      return true;
    }
    return false;
  } catch (e) {
    if (seq === assignSeq) ElMessage.error(errorText(e));
    return false;
  } finally { if (seq === assignSeq) readingAssignment.value = false; }
}
async function assign() {
  if (assigning.value || !merchantId.value || !assignmentLoaded.value) return;
  const targetMerchantId = merchantId.value;
  assigning.value = true;
  try {
    const res = await api(`admin/merchants/${targetMerchantId}/plan`, { method: 'PUT', body: { planId: planId.value || null } }) as { plan: Plan | null };
    if (merchantId.value === targetMerchantId) {
      ++assignSeq;
      readingAssignment.value = false;
      selectedPlan.value = res.plan;
      planId.value = res.plan?.id ?? '';
      assignmentLoaded.value = true;
    }
    ElMessage.success('商家商业套餐已保存');
  } catch (e) { ElMessage.error(errorText(e)); }
  finally { assigning.value = false; }
}
onMounted(load);
</script>
<style scoped>
.payment-status { margin: 16px 0; display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
.missing { flex-basis: 100%; overflow-wrap: anywhere; margin: 0; font-size: 12px; }
.actions { display: flex; justify-content: space-between; flex-wrap: wrap; align-items: center; gap: 12px; margin: 16px 0; }
.save { margin-top: 16px; }
h3 { font-size: 16px; margin-top: 24px; }
.assignment { display: flex; gap: 12px; flex-wrap: wrap; margin: 16px 0; }
.assignment .el-select { width: 280px; max-width: 100%; }
</style>
