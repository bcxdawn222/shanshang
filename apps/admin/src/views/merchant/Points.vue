<template>
  <div>
    <!-- 余额 / 充值信息加载失败：不显示默认的 0 余额，改为可重试的错误面板 -->
    <LoadError v-if="infoError" class="block" :message="infoError" :loading="loading" @retry="loadInfo" />
    <!-- 被代付：不显示余额、展示状态、低积分提醒和任何充值入口，只看自己服饰的试穿消耗 -->
    <template v-else-if="info.sponsored">
      <el-alert type="info" show-icon :closable="false" class="block" title="试穿积分由平台统一结算" />
      <ConsumptionSummary :summary="info.summary" />
      <el-row :gutter="16" class="block">
        <el-col :xs="24" :sm="8">
          <el-card v-loading="loading" shadow="never">
            <div class="stat-title">累计试穿时长</div>
            <div class="stat-value">{{ fmtDuration(info.usageMs) }}</div>
          </el-card>
        </el-col>
      </el-row>
    </template>
    <template v-else>
    <el-alert
      v-if="info.hidden"
      type="warning"
      show-icon
      :closable="false"
      class="block"
      :title="`余额低于 ${fmtPoints(info.hideThreshold)} 积分，服饰已暂停在设备展示，请充值`"
    />

    <el-alert v-if="info.lowPointsAlert" type="warning" show-icon :closable="false" class="block" :title="`积分仅剩 ${fmtPoints(info.balance)}，请尽快充值`" />
    <ConsumptionSummary :summary="info.summary" />
    <el-row :gutter="16" class="block">
      <el-col :xs="24" :sm="8">
        <el-card v-loading="loading" shadow="never">
          <el-statistic title="当前余额（积分）" :value="Number(info.balance ?? 0)" :precision="2" :value-style="info.balance < 0 ? { color: 'var(--el-color-danger)' } : info.hidden ? { color: 'var(--el-color-warning)' } : undefined" />
          <div v-if="info.hidden && info.balance >= 0" class="low-hint">低于 {{ fmtPoints(info.hideThreshold) }} 积分展示阈值</div>
        </el-card>
      </el-col>
      <el-col :xs="24" :sm="8">
        <el-card v-loading="loading" shadow="never">
          <div class="stat-title">累计试穿时长</div>
          <div class="stat-value">{{ fmtDuration(info.usageMs) }}</div>
        </el-card>
      </el-col>
      <el-col :xs="24" :sm="8">
        <el-card v-loading="loading" shadow="never">
          <div class="stat-title">设备展示</div>
          <div class="stat-value">
            <el-tag v-if="info.hidden" type="danger">已暂停</el-tag>
            <el-tag v-else type="success">展示中</el-tag>
          </div>
        </el-card>
      </el-col>
    </el-row>

    <el-card shadow="never" class="block">
      <template #header>人工充值联系</template>
      <div class="recharge">
        <el-image v-if="recharge.qrUrl" :src="mediaUrl(recharge.qrUrl)" :preview-src-list="[mediaUrl(recharge.qrUrl)]" preview-teleported fit="contain" class="qr" alt="收款码" />
        <div>
          <p>联系方式：{{ recharge.contact || '请联系平台管理员' }}</p>
          <p class="muted">扫码付款后请联系平台，管理员确认后为你加积分。试穿按秒计费，余额低于 {{ fmtPoints(info.hideThreshold) }} 积分时服饰会暂停在设备展示。</p>
        </div>
      </div>
    </el-card>
    </template>
    <MerchantRecharge v-if="(infoReady || infoError) && !info.sponsored" @paid="refresh" />

    <el-card shadow="never">
      <template #header>
        <div class="page-head" style="margin: 0">
          <span>{{ info.sponsored ? '试穿消耗' : '积分流水' }}</span>
          <div>
            <el-radio-group v-model="ledgerView" size="small" @change="onType"><el-radio-button value="sessions">单次试穿</el-radio-button><el-radio-button value="raw">原始流水</el-radio-button></el-radio-group>
            <el-select v-if="!info.sponsored" v-model="lType" size="small" placeholder="全部类型" clearable style="width: 130px; margin-right: 8px" @change="onType">
              <el-option label="全部" value="" />
              <el-option v-for="(label, key) in LEDGER_TYPE_TEXT" :key="key" :label="label" :value="key" />
            </el-select>
            <el-button size="small" :loading="lExporting" @click="exportLedger">导出</el-button>
            <el-button size="small" @click="refresh">刷新</el-button>
          </div>
        </div>
      </template>
      <LoadError v-if="lError" :message="lError" :loading="lLoading" @retry="loadLedger" />
      <ConsumptionTable v-else :items="ledger" :loading="lLoading" :hide-balance="info.sponsored" />
      <el-pagination
        v-if="!lError"
        v-model:current-page="page"
        v-model:page-size="pageSize"
        class="pager"
        background
        layout="total, sizes, prev, pager, next"
        :page-sizes="[20, 50, 100]"
        :total="total"
        @current-change="loadLedger"
        @size-change="onSize"
      />
    </el-card>
  </div>
</template>

<script setup>
import { ElMessage } from 'element-plus';
import { onMounted, ref } from 'vue';
import { api, apiDownload, mediaUrl } from '../../api.js';
import LoadError from '../../components/LoadError.vue';
import ConsumptionSummary from '../../components/points/ConsumptionSummary.vue';
import ConsumptionTable from '../../components/points/ConsumptionTable.vue';
import MerchantRecharge from '../../components/recharge/MerchantRecharge.vue';
import { LEDGER_TYPE_TAG, LEDGER_TYPE_TEXT, fmtDuration, fmtPoints, fmtTime } from '../../store.js';

const info = ref({ sponsored: false, balance: 0, usageMs: 0, hideThreshold: 5, hidden: false });
// 积分概况至少成功加载过一次；决定是否显示在线充值（被代付商家不显示）
const infoReady = ref(false);
const recharge = ref({ contact: '', qrUrl: '' });
const loading = ref(false);
// 余额 / 充值信息加载失败的原因；非空时顶部信息区显示 LoadError
const infoError = ref('');

const ledger = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const lLoading = ref(false);
// 流水加载失败的原因；非空时表格位置显示 LoadError
const lError = ref('');
// 流水类型筛选：'' 为全部
const lType = ref('');
const ledgerView = ref('sessions');

let infoSeq = 0;
let ledgerSeq = 0;

async function loadInfo() {
  const seq = ++infoSeq;
  loading.value = true;
  try {
    const p = await api('merchant/points');
    // 被代付商家的充值接口会拒绝（POINTS_SPONSORED），不去请求
    const r = p.sponsored ? { contact: '', qrUrl: '' } : await api('merchant/recharge');
    if (seq !== infoSeq) return;
    info.value = p;
    recharge.value = r;
    infoReady.value = true;
    infoError.value = '';
  } catch (e) {
    if (seq === infoSeq) infoError.value = e.message || '加载失败';
  } finally {
    if (seq === infoSeq) loading.value = false;
  }
}

async function loadLedger() {
  const seq = ++ledgerSeq;
  lLoading.value = true;
  try {
    const query = { page: page.value, pageSize: pageSize.value, view: ledgerView.value };
    if (lType.value) query.type = lType.value;
    const res = await api('merchant/points/ledger', { query });
    if (seq !== ledgerSeq) return;
    ledger.value = res.items;
    total.value = res.total;
    lError.value = '';
  } catch (e) {
    if (seq === ledgerSeq) lError.value = e.message || '加载失败';
  } finally {
    if (seq === ledgerSeq) lLoading.value = false;
  }
}

function onSize() {
  page.value = 1;
  loadLedger();
}

// 类型筛选变化：回到第 1 页重新加载
function onType() {
  page.value = 1;
  loadLedger();
}

function refresh() {
  loadInfo();
  loadLedger();
  window.dispatchEvent(new Event('shanshang:points-updated'));
}

// 导出自己的全部流水（不分页，服务端最多 10000 行）；loading 期间按钮不可再点
const lExporting = ref(false);
async function exportLedger() {
  if (lExporting.value) return;
  lExporting.value = true;
  try {
    // 带上当前类型筛选；空值由 apiDownload 过滤掉
    await apiDownload('merchant/points/ledger/export', { query: { type: info.value.sponsored ? '' : lType.value },
      filename: info.value.sponsored ? '试穿消耗.xls' : '积分流水.xls' });
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    lExporting.value = false;
  }
}

onMounted(refresh);
</script>

<style scoped>
.block {
  margin-bottom: 16px;
}
.block.el-row {
  row-gap: 12px;
}
/* 三块统计卡同高：标题 20px 行高 + 4px + 数值 32px（与 el-statistic 对齐） */
.stat-title {
  font-size: 14px;
  line-height: 20px;
  color: var(--el-text-color-regular);
  margin-bottom: 4px;
}
/* 数值是文字行高，不是控件高度，保持 32px */
.stat-value {
  font-size: 20px;
  line-height: 32px;
}
/* el-statistic 标题默认 12px，和旁边两块统一成 14px */
.block :deep(.el-statistic) {
  --el-statistic-title-font-size: 14px;
}
.block :deep(.el-statistic__content) {
  line-height: 32px;
  font-variant-numeric: tabular-nums;
}
/* 统计数值、时间、积分列等宽数字，便于纵向比对 */
.stat-value,
:deep(.num) {
  font-variant-numeric: tabular-nums;
}
.low-hint {
  margin-top: 4px;
  font-size: 12px;
  line-height: 18px;
  color: var(--el-color-warning);
}
.recharge {
  display: flex;
  flex-wrap: wrap;
  gap: 24px;
  align-items: flex-start;
}
.recharge p {
  margin: 0 0 8px;
}
.qr {
  width: 180px;
  height: 180px;
  flex: none;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
}
.pager {
  margin-top: 16px;
  justify-content: flex-end;
}
.danger {
  color: var(--el-color-danger);
}
.success {
  color: var(--el-color-success);
}
</style>
