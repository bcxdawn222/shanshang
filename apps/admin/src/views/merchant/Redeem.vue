<template>
  <div class="redeem">
    <CouponPanel />
    <el-card shadow="never" class="block">
      <template #header>核销短码</template>
      <el-form class="lookup" @submit.prevent="lookupByCode">
        <el-input
          v-model.trim="code"
          maxlength="6"
          inputmode="numeric"
          placeholder="输入顾客出示的 6 位短码"
          aria-label="核销短码"
          clearable
          class="code-input"
          @input="onCodeInput"
          @clear="onCodeInput('')"
        />
        <el-button type="primary" native-type="submit" :loading="looking" :disabled="redeeming">查询</el-button>
      </el-form>
      <p class="muted tip">也可以用已登录的手机扫顾客快照页底部的“商家核销”，打开后直接确认。</p>

      <div v-if="snap" v-loading="looking" class="snap">
        <el-image
          v-if="snap.imageUrl"
          :src="mediaUrl(snap.imageUrl)"
          :preview-src-list="[mediaUrl(snap.imageUrl)]"
          preview-teleported
          fit="cover"
          class="thumb"
          alt="试穿快照"
        />
        <div v-else class="thumb empty">图片已清理</div>
        <el-descriptions :column="1" border class="desc">
          <el-descriptions-item label="编号">{{ snap.id }}</el-descriptions-item>
          <el-descriptions-item label="短码">{{ snap.code }}</el-descriptions-item>
          <el-descriptions-item label="服饰">{{ snap.garmentTitle || '-' }}</el-descriptions-item>
          <el-descriptions-item label="生成时间">{{ fmtTime(snap.createdAt) }}</el-descriptions-item>
          <el-descriptions-item label="过期时间">{{ fmtTime(snap.expiresAt) }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="SNAPSHOT_STATE_TAG[snap.state]">{{ SNAPSHOT_STATE_TEXT[snap.state] || snap.state }}</el-tag>
            <span v-if="snap.redeemedAt" class="muted" style="margin-left: 8px">{{ fmtTime(snap.redeemedAt) }} 核销</span>
          </el-descriptions-item>
          <el-descriptions-item v-if="snap.coupon" label="优惠券">
            {{ snap.coupon.name }} · {{ snap.coupon.rule }}
          </el-descriptions-item>
          <el-descriptions-item v-if="snap.coupon" label="券有效期">{{ fmtTime(snap.coupon.expiresAt) }}</el-descriptions-item>
        </el-descriptions>
        <div v-if="snap.coupon" class="order-amount">
          <label for="redeem-order-amount">实际订单金额（元）</label>
          <el-input-number id="redeem-order-amount" v-model="orderAmount" :min="0" :max="1000000" :precision="2" placeholder="请输入实付金额" aria-label="实际订单金额" />
        </div>
        <el-button
          type="primary"
          size="large"
          class="confirm"
          :disabled="snap.state !== 'valid' || couponExpired || looking || !target"
          :loading="redeeming"
          @click="redeem"
        >
          {{ snap.state !== 'valid' ? SNAPSHOT_STATE_TEXT[snap.state] || '不可核销' : couponExpired ? '优惠券已过期' : '确认核销' }}
        </el-button>
      </div>
    </el-card>

    <el-card shadow="never">
      <template #header>
        <div class="page-head" style="margin: 0">
          <span>核销明细记录</span>
          <el-button size="small" @click="loadRecords">刷新</el-button>
        </div>
      </template>
      <div class="filters">
        <el-date-picker
          v-model="rFilter.range"
          type="daterange"
          range-separator="至"
          start-placeholder="开始日期"
          end-placeholder="结束日期"
          aria-label="按日期范围筛选扫码和核销"
          class="range"
          @change="onFilter"
        />
        <el-input
          v-model.trim="rFilter.keyword"
          maxlength="50"
          clearable
          placeholder="服饰名关键字"
          aria-label="按服饰名搜索"
          class="kw"
          @keyup.enter="onFilter"
          @clear="onFilter"
        />
        <el-button @click="onFilter">搜索</el-button>
        <el-button :loading="exporting" @click="onExport">导出</el-button>
      </div>
      <p v-if="!rError && scannedTotal !== null" class="muted record-totals">
        <span>已扫码 <strong>{{ scannedTotal }}</strong></span>
        <span>已核销 <strong>{{ total }}</strong></span>
      </p>
      <LoadError v-if="rError" :message="rError" :loading="rLoading" @retry="loadRecords" />
      <el-table v-else v-loading="rLoading" :data="records" border stripe empty-text="暂无核销记录">
        <el-table-column label="核销时间" width="150" class-name="num">
          <template #default="{ row }">{{ fmtTime(row.redeemedAt) }}</template>
        </el-table-column>
        <el-table-column prop="code" label="短码" width="90" align="center" class-name="num" />
        <el-table-column prop="id" label="编号" width="82" align="center" class-name="num" />
        <el-table-column label="服饰" min-width="140" show-overflow-tooltip>
          <template #default="{ row }">{{ row.garmentTitle || '-' }}</template>
        </el-table-column>
        <el-table-column label="券名称" min-width="130" show-overflow-tooltip><template #default="{ row }">{{ row.coupon?.name || '服饰优惠' }}</template></el-table-column>
        <el-table-column label="订单 / 优惠金额" min-width="150"><template #default="{ row }">
          {{ row.coupon?.orderFen != null ? `¥${(row.coupon.orderFen / 100).toFixed(2)} / ¥${(row.coupon.discountFen / 100).toFixed(2)}` : '—' }}
        </template></el-table-column>
        <el-table-column label="核销方式" width="110"><template #default>设备短码</template></el-table-column>
        <el-table-column label="核销人" width="90"><template #default="{ row }">{{ row.operatorId || '—' }}</template></el-table-column>
        <el-table-column label="登记状态" width="100"><template #default><el-tag type="success" size="small">已登记</el-tag></template></el-table-column>
        <el-table-column label="生成时间" width="150" class-name="wide-only num" label-class-name="wide-only">
          <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
        </el-table-column>
      </el-table>
      <el-pagination
        v-if="!rError"
        v-model:current-page="page"
        v-model:page-size="pageSize"
        class="pager"
        background
        layout="total, sizes, prev, pager, next"
        :page-sizes="[20, 50, 100]"
        :total="total"
        @current-change="loadRecords"
        @size-change="onSize"
      />
    </el-card>
  </div>
</template>

<script setup>
import { ElMessage } from 'element-plus';
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, apiDownload, mediaUrl } from '../../api.js';
import LoadError from '../../components/LoadError.vue';
import CouponPanel from '../../components/coupons/CouponPanel.vue';
import { SNAPSHOT_STATE_TAG, SNAPSHOT_STATE_TEXT, fmtTime } from '../../store.js';

const route = useRoute();
const router = useRouter();

const code = ref('');
const snap = ref(null);
// 当前查询凭据：{ code } 或 { token }（手机扫码进来带 token），核销时原样提交
const target = ref(null);
const looking = ref(false);
const redeeming = ref(false);
const orderAmount = ref(null);
const clock = ref(Date.now());
const couponExpired = computed(() => Boolean(snap.value?.coupon?.expiresAt && snap.value.coupon.expiresAt <= clock.value));

const records = ref([]);
const total = ref(0);
const scannedTotal = ref(null);
const page = ref(1);
const pageSize = ref(20);
const rLoading = ref(false);
// 核销记录加载失败的原因；非空时表格位置显示 LoadError
const rError = ref('');

let lookupSeq = 0;
let recordsSeq = 0;
let expiryTimer = null;
let disposed = false;
const REFRESH_CODES = new Set(['SNAPSHOT_REDEEMED', 'SNAPSHOT_EXPIRED', 'SNAPSHOT_PENDING', 'COUPON_EXPIRED']);

function clearExpiryTimer() {
  if (expiryTimer) {
    clearTimeout(expiryTimer);
    expiryTimer = null;
  }
}

function scheduleExpiryTick(expiresAt) {
  clearExpiryTimer();
  if (disposed || !expiresAt) return;
  const delay = expiresAt - Date.now();
  if (delay > 0 && delay <= 86_400_000) {
    expiryTimer = setTimeout(() => {
      expiryTimer = null;
      if (!disposed) clock.value = Date.now();
    }, delay + 50);
  }
}

function clearSnap() {
  clearExpiryTimer();
  snap.value = null;
  target.value = null;
  orderAmount.value = null;
}

function onCodeInput(val) {
  const digits = String(val ?? '').replace(/\D/g, '');
  code.value = digits;
  if (target.value && target.value.code !== digits) {
    lookupSeq += 1;
    looking.value = false;
    clearSnap();
  }
}

async function lookup(body) {
  if (!body || disposed) return;
  const seq = ++lookupSeq;
  looking.value = true;
  try {
    const res = await api('merchant/redeem/lookup', { method: 'POST', body });
    if (disposed || seq !== lookupSeq) return;
    clock.value = Date.now();
    snap.value = res;
    target.value = body;
    orderAmount.value = null;
    scheduleExpiryTick(res.coupon?.expiresAt);
  } catch (e) {
    if (disposed || seq !== lookupSeq) return;
    // 不存在 / 跨商家 / 限流等，按服务端 message 提示
    clearSnap();
    ElMessage.error(e.message);
  } finally {
    if (!disposed && seq === lookupSeq) looking.value = false;
  }
}

function lookupByCode() {
  if (looking.value || redeeming.value || disposed) return;
  if (!/^\d{6}$/.test(code.value)) {
    ElMessage.warning('请输入 6 位数字短码');
    return;
  }
  // 手输短码后去掉地址里的 token，避免刷新又查回扫码那张
  if (route.query.token) router.replace({ query: {} });
  clearSnap();
  lookup({ code: code.value });
}

async function redeem() {
  clock.value = Date.now();
  if (redeeming.value || looking.value || disposed || !target.value || snap.value?.state !== 'valid' || couponExpired.value) return;
  const body = { ...target.value };
  if (snap.value?.coupon) {
    if (orderAmount.value === null || typeof orderAmount.value !== 'number' || !Number.isFinite(orderAmount.value) || orderAmount.value < 0) {
      ElMessage.warning('请填写实际订单金额后再确认核销');
      return;
    }
    body.orderFen = Math.round(orderAmount.value * 100);
  }
  const currentTarget = target.value;
  const seq = ++lookupSeq;
  redeeming.value = true;
  try {
    const res = await api('merchant/redeem', { method: 'POST', body });
    if (disposed) return;
    ElMessage.success('核销成功');
    if (seq === lookupSeq) {
      clock.value = Date.now();
      snap.value = res;
      code.value = '';
      clearExpiryTimer();
    }
    page.value = 1;
    loadRecords();
  } catch (e) {
    if (disposed) return;
    ElMessage.error(e.message);
    clock.value = Date.now();
    // 仅在快照/优惠券状态变化（已核销 / 过期 / 待确认）时刷新；金额门槛或时间规则报错保留当前输入
    if (seq === lookupSeq && REFRESH_CODES.has(e.code)) lookup(currentTarget);
  } finally {
    redeeming.value = false;
  }
}

async function loadRecords() {
  if (disposed) return;
  const seq = ++recordsSeq;
  rLoading.value = true;
  try {
    const res = await api('merchant/redemptions', { query: { page: page.value, pageSize: pageSize.value, ...filterQuery() } });
    if (disposed || seq !== recordsSeq) return;
    records.value = res.items;
    total.value = res.total;
    scannedTotal.value = res.scannedTotal ?? null;
    rError.value = '';
  } catch (e) {
    if (!disposed && seq === recordsSeq) rError.value = e.message || '加载失败';
  } finally {
    if (!disposed && seq === recordsSeq) rLoading.value = false;
  }
}

function onSize() {
  page.value = 1;
  loadRecords();
}

// 筛选：日期范围按本地日的 00:00 ~ 23:59:59.999 转毫秒时间戳；服饰名关键字服务端包含匹配
const rFilter = reactive({ range: null, keyword: '' });
function filterQuery() {
  const [start, end] = rFilter.range ?? [];
  return {
    from: start ? new Date(start).setHours(0, 0, 0, 0) : undefined,
    to: end ? new Date(end).setHours(23, 59, 59, 999) : undefined,
    keyword: rFilter.keyword || undefined,
  };
}
// 切换筛选回到第 1 页
function onFilter() {
  page.value = 1;
  loadRecords();
}

// 导出：带当前筛选（不分页，服务端最多 10000 行）；loading 期间按钮不可再点
const exporting = ref(false);
async function onExport() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    await apiDownload('merchant/redemptions/export', { query: filterQuery(), filename: '核销记录.xls' });
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    exporting.value = false;
  }
}

// 扫码进来：?token=<token> 直接查询（同页再次扫码时 query 变化也会触发）
watch(
  () => route.query.token,
  (token, prev) => {
    if (typeof token === 'string' && token) {
      clearSnap();
      lookup({ token });
    } else if (prev && !looking.value && target.value?.token === prev) {
      clearSnap();
    }
  },
  { immediate: true },
);

onMounted(loadRecords);
onUnmounted(() => {
  disposed = true;
  lookupSeq += 1;
  recordsSeq += 1;
  clearExpiryTimer();
});
</script>

<style scoped>
.block {
  margin-bottom: 16px;
}
.order-amount { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; width: 100%; }
/* 短码输入框和查询按钮同高：表单默认 42px，按钮是 40px，这里统一回 40px */
.lookup {
  --el-component-size: 40px;
  display: flex;
  align-items: center;
  gap: 12px;
}
.code-input {
  max-width: 260px;
  font-size: 18px;
  letter-spacing: 4px;
}
.tip {
  margin: 8px 0 0;
}
.snap {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  align-items: flex-start;
  margin-top: 16px;
}
.thumb {
  width: 160px;
  height: 213px;
  flex: none;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 12px;
}
.thumb.empty {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--el-text-color-secondary);
  font-size: 13px;
  background: var(--el-fill-color-light);
}
.desc {
  flex: 1;
  min-width: 260px;
}
.confirm {
  width: 100%;
}
.pager {
  margin-top: 16px;
  justify-content: flex-end;
}
/* 时间、短码列等宽数字，便于纵向比对 */
:deep(.num) {
  font-variant-numeric: tabular-nums;
}
.filters {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}
.filters .range {
  max-width: 320px;
}
.record-totals { display: flex; gap: 16px; margin: 0 0 12px; }
.filters .kw {
  width: 200px;
}
/* 手机扫码打开：图片居中、输入框占满、表格只留关键列 */
@media (max-width: 768px) {
  /* 手机上短码输入框 / 查询按钮 46px，满足 44px 触控目标（表单内默认只有 42px） */
  .lookup {
    --el-component-size: 46px;
  }
  .code-input {
    max-width: none;
    flex: 1;
  }
  .snap {
    justify-content: center;
  }
  /* 375px：快照图占满宽度（3:4 预留空间），说明表格和确认按钮各占一行 */
  .thumb {
    width: 100%;
    max-width: 260px;
    height: auto;
    aspect-ratio: 3 / 4;
  }
  .desc {
    min-width: 100%;
  }
  .code-input {
    letter-spacing: 6px;
  }
  .filters .range {
    max-width: none;
    width: 100%;
  }
  .pager {
    justify-content: center;
  }
  .filters .kw {
    flex: 1;
    min-width: 160px;
  }
  :deep(.wide-only) {
    display: none;
  }
}
</style>
