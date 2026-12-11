<template>
  <div>
    <el-tabs v-model="tab" @tab-change="onTab">
      <el-tab-pane label="充值与商业套餐" name="recharge" lazy><AdminRecharge /></el-tab-pane>
      <!-- 商家余额 -->
      <el-tab-pane label="商家余额" name="balances">
        <div class="page-head">
          <span class="muted">余额低于隐藏阈值（{{ fmtPoints(config.hideThreshold) }} 积分）的商家，其服饰不在设备展示</span>
          <div class="head-actions">
            <el-input
              v-model="keyword"
              class="search"
              clearable
              :prefix-icon="Search"
              placeholder="品牌名 / 用户名"
              aria-label="品牌名 / 用户名"
            />
            <el-button :loading="recon.loading" @click="openReconcile">对账</el-button>
            <el-button @click="loadMerchants">刷新</el-button>
          </div>
        </div>
        <LoadError v-if="mLoadError" :message="mLoadError" :loading="mLoading" @retry="loadMerchants" />
        <el-table v-else v-loading="mLoading" :data="filtered" border stripe :empty-text="emptyText('暂无商家')">
          <el-table-column prop="username" label="用户名" min-width="110" />
          <el-table-column prop="brandName" label="品牌" min-width="130" />
          <el-table-column label="状态" width="90" align="center">
            <template #default="{ row }">
              <el-tag :type="STATUS_TAG[row.status]">{{ STATUS_TEXT[row.status] || row.status }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="balance" label="余额（积分）" width="130" align="right" class-name="num" sortable>
            <template #default="{ row }">
              <span :class="{ danger: row.balance < 0 }">{{ fmtPoints(row.balance) }}</span>
            </template>
          </el-table-column>
          <el-table-column label="累计试穿时长" width="130" align="center" class-name="num">
            <template #default="{ row }">{{ fmtDuration(row.usageMs) }}</template>
          </el-table-column>
          <el-table-column label="设备展示" width="100" align="center">
            <template #default="{ row }">
              <el-tag v-if="row.hidden" type="danger">已隐藏</el-tag>
              <el-tag v-else type="success">展示中</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="200" fixed="right">
            <template #default="{ row }">
              <el-button link type="success" @click="openAdjust(row, 'add')">加积分</el-button>
              <el-button link type="warning" @click="openAdjust(row, 'deduct')">扣积分</el-button>
              <el-button link type="primary" @click="viewLedger(row)">流水</el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <!-- 积分流水 -->
      <el-tab-pane label="积分流水" name="ledger">
        <div class="page-head">
          <div class="filters">
            <el-radio-group v-model="filter.view" @change="searchLedger"><el-radio-button value="sessions">单次试穿</el-radio-button><el-radio-button value="raw">原始流水</el-radio-button></el-radio-group>
            <el-select v-model="filter.merchantId" placeholder="全部商家" clearable filterable style="width: 200px" @change="searchLedger">
              <el-option v-for="m in merchants" :key="m.merchantId" :label="`${m.brandName}（${m.username}）`" :value="m.merchantId" />
            </el-select>
            <el-select v-model="filter.type" placeholder="全部类型" clearable style="width: 150px" @change="searchLedger">
              <el-option v-for="(label, key) in LEDGER_TYPE_TEXT" :key="key" :label="label" :value="key" />
            </el-select>
          </div>
          <div>
            <el-button @click="loadLedger">刷新</el-button>
            <el-button :loading="lExporting" @click="exportLedger">导出</el-button>
          </div>
        </div>
        <LoadError v-if="lError" :message="lError" :loading="lLoading" @retry="loadLedger" />
        <ConsumptionSummary :summary="ledgerSummary" />
        <ConsumptionTable v-if="!lError" :items="ledger" :loading="lLoading" admin />
        <el-pagination
          v-if="!lError"
          v-model:current-page="filter.page"
          v-model:page-size="filter.pageSize"
          class="pager"
          background
          layout="total, sizes, prev, pager, next"
          :page-sizes="[20, 50, 100]"
          :total="ledgerTotal"
          @current-change="loadLedger"
          @size-change="searchLedger"
        />
      </el-tab-pane>

      <!-- 积分配置 -->
      <el-tab-pane label="积分配置" name="config">
        <el-card shadow="never">
          <!-- 配置加载失败时不渲染表单，避免把默认值当成服务端配置保存 -->
          <LoadError v-if="cError" :message="cError" :loading="cLoading" @retry="loadConfig" />
          <template v-else>
          <el-form ref="cfgRef" v-loading="cLoading" :model="cfg" :rules="cfgRules" label-width="130px" @submit.prevent="saveConfig">
            <el-row :gutter="24">
              <el-col :xs="24" :lg="12">
                <el-form-item label="每分钟扣费" prop="pointsPerMinute">
                  <el-input-number v-model="cfg.pointsPerMinute" :min="0.01" :max="100" :step="0.1" :precision="2" />
                  <span class="unit">积分 / 分钟，按秒累计</span>
                </el-form-item>
              </el-col>
              <el-col :xs="24" :lg="12">
                <el-form-item label="隐藏阈值" prop="hideThreshold">
                  <el-input-number v-model="cfg.hideThreshold" :min="0" :max="100000" :precision="2" />
                  <span class="unit">积分，余额低于此值服饰暂停展示</span>
                </el-form-item>
              </el-col>
              <el-col :xs="24" :lg="12">
                <el-form-item label="单次试穿上限" prop="tryonMaxMinutes">
                  <el-input-number v-model="cfg.tryonMaxMinutes" :min="1" :max="30" :step="1" :precision="0" />
                  <span class="unit">分钟</span>
                </el-form-item>
              </el-col>
              <el-col :xs="24" :lg="12">
                <el-form-item label="待机进入播放" prop="idleMinutes">
                  <el-input-number v-model="cfg.idleMinutes" :min="1" :max="60" :step="1" :precision="0" />
                  <span class="unit">分钟无操作进入广告播放；试穿中会先结束试穿</span>
                </el-form-item>
              </el-col>
              <el-col :xs="24" :lg="12">
                <el-form-item label="算力换算比例" prop="computeRatio">
                  <el-input v-model.trim="cfg.computeRatio" maxlength="20" placeholder="平台积分 : 算力单位，如 1:10" style="width: 220px" />
                  <span class="unit">仅总后台可见，商家不可见</span>
                </el-form-item>
              </el-col>
              <el-col :xs="24" :lg="12">
                <el-form-item label="充值联系方式" prop="rechargeContact">
                  <el-input v-model.trim="cfg.rechargeContact" maxlength="200" show-word-limit placeholder="如：微信 xxx / 电话 xxx" />
                </el-form-item>
              </el-col>
            </el-row>
            <el-form-item>
              <el-button type="primary" native-type="submit" :loading="cSaving">保存</el-button>
            </el-form-item>
          </el-form>

          <el-divider />

          <el-form label-width="130px">
            <el-form-item label="收款码">
              <div class="qr-box">
                <el-image
                  v-if="config.rechargeQrUrl"
                  :src="mediaUrl(config.rechargeQrUrl)"
                  :preview-src-list="[mediaUrl(config.rechargeQrUrl)]"
                  preview-teleported
                  fit="contain"
                  class="qr"
                  alt="收款码"
                />
                <div v-else class="muted">尚未上传</div>
                <div class="qr-ops">
                  <input ref="qrInput" type="file" accept="image/jpeg,image/png,image/webp" aria-label="收款码图片" hidden @change="uploadQr" />
                  <el-button :loading="qrUploading" @click="qrInput.click()">{{ config.rechargeQrUrl ? '更换收款码' : '上传收款码' }}</el-button>
                  <span class="muted">JPG / PNG / WebP，不超过 10MB；商家在“积分与充值”页看到</span>
                </div>
              </div>
            </el-form-item>
          </el-form>
          </template>
        </el-card>
      </el-tab-pane>

      <!-- 算力账户余额与低余额弹窗阈值 -->
      <el-tab-pane label="算力余额" name="compute" lazy><ComputeBalanceCard /></el-tab-pane>
    </el-tabs>

    <!-- 加/扣积分 -->
    <el-dialog v-model="adjust.open" :title="adjust.form.type === 'add' ? '加积分' : '扣积分'" width="460px"
      :close-on-click-modal="!adjust.saving" :close-on-press-escape="!adjust.saving" :show-close="!adjust.saving"
      @closed="adjustRef?.clearValidate()">
      <p class="muted" style="margin-top: 0">
        商家：{{ adjust.row?.brandName }}（当前余额 {{ fmtPoints(adjust.row?.balance) }} 积分）
      </p>
      <el-form ref="adjustRef" :model="adjust.form" :rules="adjustRules" label-width="70px" @submit.prevent="submitAdjust">
        <el-form-item label="类型" prop="type">
          <el-radio-group v-model="adjust.form.type">
            <el-radio value="add">加积分</el-radio>
            <el-radio value="deduct">扣积分</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="数量" prop="amount">
          <el-input-number v-model="adjust.form.amount" :min="0.01" :max="1000000" :precision="2" />
          <span class="unit">积分</span>
        </el-form-item>
        <el-form-item label="备注" prop="note">
          <el-input v-model="adjust.form.note" type="textarea" :rows="3" maxlength="200" show-word-limit placeholder="必填，如：线下收款 100 元，单号 xxx" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="adjust.saving" @click="adjust.open = false">取消</el-button>
        <el-button :type="adjust.form.type === 'add' ? 'primary' : 'warning'" :loading="adjust.saving" @click="submitAdjust">确定</el-button>
      </template>
    </el-dialog>

    <!-- PT-06 积分对账：余额快照 vs 流水之和 -->
    <el-dialog v-model="recon.open" title="积分对账" width="680px">
      <el-alert
        v-if="!recon.loading && recon.error"
        type="error"
        :closable="false"
        show-icon
        :title="`对账失败：${recon.error}`"
        style="margin-bottom: 12px"
      />
      <el-alert
        v-else-if="!recon.loading && recon.checked && reconBad === 0"
        type="success"
        :closable="false"
        show-icon
        title="账目一致"
        style="margin-bottom: 12px"
      />
      <el-alert
        v-else-if="!recon.loading && recon.checked"
        type="error"
        :closable="false"
        show-icon
        :title="`有 ${reconBad} 个商家余额与流水不一致`"
        style="margin-bottom: 12px"
      />
      <el-table v-loading="recon.loading" :data="recon.items" border max-height="420" :row-class-name="reconRowClass" empty-text="暂无商家">
        <el-table-column label="商家" min-width="140" show-overflow-tooltip>
          <template #default="{ row }">{{ row.brandName || `商家 #${row.merchantId}` }}</template>
        </el-table-column>
        <el-table-column label="余额快照" width="110" align="right" class-name="num">
          <template #default="{ row }">{{ fmtPoints(row.balanceMilli / 1000) }}</template>
        </el-table-column>
        <el-table-column label="流水之和" width="110" align="right" class-name="num">
          <template #default="{ row }">{{ fmtPoints(row.ledgerSumMilli / 1000) }}</template>
        </el-table-column>
        <el-table-column label="差异（毫积分）" width="120" align="right" class-name="num">
          <template #default="{ row }">
            <span :class="{ danger: row.diffMilli !== 0 }">{{ row.diffMilli }}</span>
          </template>
        </el-table-column>
        <el-table-column label="结果" width="90" align="center">
          <template #default="{ row }">
            <el-tag v-if="row.diffMilli !== 0" type="danger">不一致</el-tag>
            <el-tag v-else type="success">一致</el-tag>
          </template>
        </el-table-column>
      </el-table>
      <template #footer>
        <el-button :loading="recon.loading" @click="loadReconcile">重新对账</el-button>
        <el-button type="primary" @click="recon.open = false">关闭</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { Search } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api, apiDownload, mediaUrl } from '../../api.js';
import ComputeBalanceCard from '../../components/points/ComputeBalanceCard.vue';
import LoadError from '../../components/LoadError.vue';
import ConsumptionSummary from '../../components/points/ConsumptionSummary.vue';
import ConsumptionTable from '../../components/points/ConsumptionTable.vue';
import AdminRecharge from '../../components/recharge/AdminRecharge.vue';
import { useDirtyGuard } from '../../composables/useDirtyGuard.js';
import { useListQuery } from '../../composables/useListQuery.js';
import {
  LEDGER_TYPE_TAG,
  LEDGER_TYPE_TEXT,
  STATUS_TAG,
  STATUS_TEXT,
  fmtDuration,
  fmtPoints,
  fmtTime,
} from '../../store.js';

const route = useRoute();
const TABS = ['recharge', 'balances', 'ledger', 'config', 'compute'];
const tab = ref(TABS.includes(route.query.tab) ? route.query.tab : 'balances');
// 低余额弹窗点“查看余额”会带 ?tab=compute，已在本页时也要切过去
watch(() => route.query.tab, (value) => { if (TABS.includes(value)) tab.value = value; });

// ---- 商家余额 ----
const merchants = ref([]);
const mLoading = ref(false);
// 余额表本地搜索（品牌名 / 用户名），关键字同步到 URL；流水页的商家下拉仍用全量 merchants
const { keyword, filtered, emptyText } = useListQuery(merchants, ['brandName', 'username']);
// 余额列表加载失败的原因；非空时表格位置显示 LoadError
const mLoadError = ref('');

let merchantsSeq = 0;
async function loadMerchants() {
  const seq = ++merchantsSeq;
  mLoading.value = true;
  try {
    const res = await api('admin/points/merchants');
    if (seq !== merchantsSeq) return;
    merchants.value = res.items;
    mLoadError.value = '';
  } catch (e) {
    if (seq === merchantsSeq) mLoadError.value = e.message || '加载失败';
  } finally {
    if (seq === merchantsSeq) mLoading.value = false;
  }
}

// ---- 对账（PT-06）----
const recon = reactive({ open: false, loading: false, items: [], error: '', checked: false });
const reconBad = computed(() => recon.items.filter((r) => r.diffMilli !== 0).length);
const reconRowClass = ({ row }) => (row.diffMilli !== 0 ? 'recon-bad' : '');

async function loadReconcile() {
  if (recon.loading) return false;
  recon.loading = true;
  recon.error = '';
  try {
    recon.items = (await api('admin/points/reconcile')).items;
    recon.checked = true;
    return true;
  } catch (e) {
    recon.error = e.message || '对账失败';
    ElMessage.error(recon.error);
    return false;
  } finally {
    recon.loading = false;
  }
}

async function openReconcile() {
  if (!(await loadReconcile())) return;
  recon.open = true;
  if (reconBad.value === 0) ElMessage.success('账目一致');
}

// ---- 加/扣积分 ----
const adjustRef = ref();
const adjust = reactive({ open: false, saving: false, row: null, form: { type: 'add', amount: 100, note: '' } });
const adjustRules = {
  type: [{ required: true, message: '请选择类型', trigger: 'change' }],
  amount: [{ required: true, message: '请填写数量', trigger: 'blur' }],
  note: [
    {
      validator: (_r, v, cb) => (v && v.trim() && v.trim().length <= 200 ? cb() : cb(new Error('请填写备注（200 字以内）'))),
      trigger: 'blur',
    },
  ],
};

function openAdjust(row, type) {
  if (adjust.saving) return;
  Object.assign(adjust, { open: true, saving: false, row, form: { type, amount: 100, note: '' } });
}

async function submitAdjust() {
  if (adjust.saving) return;
  adjust.saving = true;
  let adjusted = false;
  try {
    if (!(await adjustRef.value.validate().catch(() => false))) return;
    const { type, amount, note } = adjust.form;
    const res = await api(`admin/merchants/${adjust.row.merchantId}/points`, {
      method: 'POST',
      body: { type, amount, note: note.trim() },
    });
    adjusted = true;
    ledgerStale = true;
    ElMessage.success(`已${type === 'add' ? '加' : '扣'}积分，当前余额 ${fmtPoints(res.balance)}`);
    adjust.open = false;
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    adjust.saving = false;
  }
  if (adjusted) {
    await loadMerchants();
    if (tab.value === 'ledger') await loadLedger();
  }
}

// ---- 流水 ----
const ledger = ref([]);
const ledgerTotal = ref(0);
const lLoading = ref(false);
// 流水加载失败的原因；非空时表格位置显示 LoadError
const lError = ref('');
const filter = reactive({ merchantId: '', type: '', page: 1, pageSize: 20, view: 'sessions' });
const ledgerSummary = ref(null);

let ledgerSeq = 0;
let ledgerStale = false;
async function loadLedger() {
  const seq = ++ledgerSeq;
  lLoading.value = true;
  try {
    const res = await api('admin/points/ledger', { query: { ...filter } });
    if (seq !== ledgerSeq) return;
    ledger.value = res.items;
    ledgerSummary.value = res.summary;
    ledgerTotal.value = res.total;
    ledgerStale = false;
    lError.value = '';
  } catch (e) {
    if (seq === ledgerSeq) lError.value = e.message || '加载失败';
  } finally {
    if (seq === ledgerSeq) lLoading.value = false;
  }
}

function searchLedger() {
  filter.page = 1;
  loadLedger();
}

// 导出流水：带当前商家 / 类型筛选（不分页，服务端最多 10000 行）；loading 期间按钮不可再点
const lExporting = ref(false);
async function exportLedger() {
  if (lExporting.value) return;
  lExporting.value = true;
  try {
    const { merchantId, type } = filter;
    await apiDownload('admin/points/ledger/export', { query: { merchantId, type }, filename: '积分流水.xls' });
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    lExporting.value = false;
  }
}

function viewLedger(row) {
  Object.assign(filter, { merchantId: row.merchantId, type: '', page: 1 });
  tab.value = 'ledger';
  loadLedger();
}

// ---- 配置 ----
const cfgRef = ref();
const config = ref({ pointsPerMinute: 1, hideThreshold: 5, computeRatio: '', rechargeContact: '', rechargeQrUrl: '', tryonMaxMinutes: 5, idleMinutes: 4 });
const cfg = reactive({ pointsPerMinute: 1, hideThreshold: 5, computeRatio: '', rechargeContact: '', tryonMaxMinutes: 5, idleMinutes: 4 });
const cLoading = ref(false);
// 配置加载失败的原因；非空时不渲染表单，改为显示 LoadError
const cError = ref('');
const cSaving = ref(false);
const cfgRules = {
  pointsPerMinute: [{ required: true, message: '请填写每分钟扣费', trigger: 'blur' }],
  hideThreshold: [{ required: true, message: '请填写隐藏阈值', trigger: 'blur' }],
  tryonMaxMinutes: [{ required: true, message: '请填写单次试穿上限', trigger: 'blur' }],
  idleMinutes: [{ required: true, message: '请填写待机进入播放时间', trigger: 'blur' }],
};

// 积分配置表单的未保存提示；fillConfig 用服务端值覆盖表单，之后即视为已保存
const { dirty, markClean } = useDirtyGuard(() => cfg);

function fillConfig(c) {
  config.value = c;
  for (const k of Object.keys(cfg)) cfg[k] = c[k] ?? cfg[k];
  markClean();
}

let configSeq = 0;
async function loadConfig() {
  const seq = ++configSeq;
  cLoading.value = true;
  try {
    const res = await api('admin/points/config');
    if (seq !== configSeq) return;
    fillConfig(res);
    cError.value = '';
  } catch (e) {
    if (seq === configSeq) cError.value = e.message || '加载失败';
  } finally {
    if (seq === configSeq) cLoading.value = false;
  }
}

async function saveConfig() {
  if (cSaving.value) return;
  if (!(await cfgRef.value.validate().catch(() => false))) return;
  cSaving.value = true;
  try {
    fillConfig(await api('admin/points/config', { method: 'PUT', body: { ...cfg } }));
    ElMessage.success('已保存');
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    cSaving.value = false;
  }
}

const qrInput = ref();
const qrUploading = ref(false);

async function uploadQr(e) {
  if (qrUploading.value) return;
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) return ElMessage.warning('仅支持 JPG / PNG / WebP');
  if (file.size > 10 * 1024 * 1024) return ElMessage.warning('图片不能超过 10MB');
  const fd = new FormData();
  fd.append('image', file);
  qrUploading.value = true;
  try {
    const res = await api('admin/points/recharge-qr', { method: 'POST', body: fd });
    config.value = { ...config.value, rechargeQrUrl: res.rechargeQrUrl ?? config.value.rechargeQrUrl };
    ElMessage.success('收款码已更新');
  } catch (err) {
    ElMessage.error(err.message);
  } finally {
    qrUploading.value = false;
  }
}

function onTab(name) {
  if (name === 'ledger' && (!ledger.value.length || ledgerStale)) loadLedger();
  // 有未保存的修改或正在加载时不重新拉取，免得切 tab 把改动覆盖掉
  if (name === 'config' && !dirty.value && !cLoading.value) loadConfig();
}

onMounted(() => {
  loadMerchants();
  loadConfig();
});
</script>

<style scoped>
.head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.search {
  width: 240px;
}
@media (max-width: 768px) {
  .head-actions,
  .search {
    width: 100%;
  }
}
.filters {
  display: flex;
  gap: 12px;
}
.pager {
  margin-top: 16px;
  justify-content: flex-end;
}
.unit {
  margin-left: 12px;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
.danger {
  color: var(--el-color-danger);
}
.success {
  color: var(--el-color-success);
}
/* 余额、变动、时长、时间列等宽数字，便于纵向比对 */
:deep(.num) {
  font-variant-numeric: tabular-nums;
}
/* 对账不一致的行标红；el-table 行在子组件内，需穿透 scoped */
:deep(.el-table .recon-bad > td.el-table__cell) {
  background: var(--el-color-danger-light-9);
}
.qr {
  display: block;
  width: 180px;
  height: 180px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
}
.qr-ops {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
}
/* 表单内容区行高随控件变成 42px，收款码区域的说明文字单独收回 20px */
.qr-box {
  line-height: 20px;
}
</style>
