<script setup lang="ts">
import { at } from '../../i18n';
import { computed, onMounted, ref } from 'vue';
import { Refresh } from '@element-plus/icons-vue';
import { useRouter } from 'vue-router';
import { mediaUrl } from '../../api.js';
import { getMerchantGarments, getMerchantPoints, getMerchantProfile, getMerchantReport,
  type GarmentSummary, type MerchantPoints, type MerchantProfile, type MerchantReport } from '../../merchantApi';
import { fmtDuration, fmtPoints, fmtTime } from '../../store.js';
import LoadError from '../../components/LoadError.vue';
import StatsChart from '../../components/StatsChart.vue';
import SubscriptionSummary from '../../components/subscriptions/SubscriptionSummary.vue';

const router = useRouter();
const account = ref<MerchantProfile>();
const points = ref<MerchantPoints>();
const garments = ref<GarmentSummary[]>();
const report = ref<MerchantReport>();
const loading = ref(false);
const error = ref('');
const pointsError = ref('');
const garmentsError = ref('');
const reportError = ref('');
const statusLabels = computed<Record<string, string>>(() => ({ approved: at('已通过', 'Approved'), pending: at('待审核', 'Pending review'), rejected: at('已驳回', 'Rejected'), disabled: at('已停用', 'Disabled') }));
const metrics = computed(() => [
  { key: 'tryonCount', label: at('服饰试穿次数', 'Garment try-ons'), duration: false },
  { key: 'tryonMs', label: at('服饰试穿时长', 'Garment try-on time'), duration: true },
  { key: 'brandClicks', label: at('品牌点击次数', 'Brand clicks'), duration: false },
  { key: 'recommendCount', label: at('AI 推荐次数', 'AI recommendations'), duration: false },
  { key: 'redeemCount', label: at('核销件数', 'Items redeemed'), duration: false },
] as const);
const comparisons = computed(() => metrics.value.map(metric => {
  const days = report.value?.daily ?? [];
  const previous = days.at(-2)?.[metric.key] ?? 0;
  const today = days.at(-1)?.[metric.key] ?? 0;
  return { ...metric, previous, today, change: today - previous };
}));
const popular = computed(() => (report.value?.byGarment ?? []).filter(row => row.tryonCount > 0).slice(0, 3));
const garmentMap = computed(() => new Map((garments.value ?? []).map(item => [item.id, item])));
const rejected = computed(() => garments.value?.filter(item => item.status === 'rejected').length ?? 0);
const reviewing = computed(() => garments.value?.filter(item => item.status === 'reviewing').length ?? 0);
const displayCount = computed(() => garments.value?.filter(item => item.placement === 'display').length);
const hasTodo = computed(() => points.value?.hidden || rejected.value || reviewing.value);
const tryonDays = computed(() => report.value?.daily.map(row => ({ day: row.day, value: row.tryonCount })) ?? []);
const redeemDays = computed(() => report.value?.daily.map(row => ({ day: row.day, value: row.redeemCount })) ?? []);

const summaryKey = ref(0);
let loadSeq = 0;

async function reload(refreshSummary = false) {
  const seq = ++loadSeq;
  loading.value = true;
  error.value = pointsError.value = garmentsError.value = reportError.value = '';
  try {
    const profile = await getMerchantProfile();
    if (seq !== loadSeq) return;
    account.value = profile;
    if (refreshSummary && profile.status === 'approved') summaryKey.value += 1;
    if (profile.status !== 'approved') return;
    const to = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    const from = new Date(Date.parse(to) - 6 * 86400_000).toISOString().slice(0, 10);
    const [p, g, r] = await Promise.allSettled([getMerchantPoints(), getMerchantGarments(), getMerchantReport(from, to)]);
    if (seq !== loadSeq) return;
    if (p.status === 'fulfilled') points.value = p.value;
    else { points.value = undefined; pointsError.value = p.reason instanceof Error ? p.reason.message : at('积分加载失败', 'Failed to load points'); }
    if (g.status === 'fulfilled') garments.value = g.value;
    else { garments.value = undefined; garmentsError.value = g.reason instanceof Error ? g.reason.message : at('服饰加载失败', 'Failed to load garments'); }
    if (r.status === 'fulfilled') report.value = r.value;
    else { report.value = undefined; reportError.value = r.reason instanceof Error ? r.reason.message : at('统计加载失败', 'Failed to load stats'); }
  } catch (cause) { if (seq === loadSeq) error.value = cause instanceof Error ? cause.message : at('账号加载失败', 'Failed to load account'); }
  finally { if (seq === loadSeq) loading.value = false; }
}
onMounted(() => void reload(false));
</script>

<template>
  <div class="merchant-overview" v-loading="loading">
    <div class="overview-toolbar">
      <span class="muted">{{ at('近 7 日经营数据 · 北京时间', 'Last 7 days · Beijing time') }}</span>
      <el-button :icon="Refresh" :loading="loading" @click="reload(true)">{{ at('刷新', 'Refresh') }}</el-button>
    </div>
    <LoadError v-if="error" :message="error" :loading="loading" @retry="reload(true)" />
    <template v-else-if="account">
      <el-result v-if="account.status !== 'approved'" :icon="account.status === 'pending' ? 'info' : 'warning'"
        :title="at(`账号${statusLabels[account.status] || account.status}`, `Account: ${statusLabels[account.status] || account.status}`)"
        :sub-title="account.merchant.reviewNote || at('审核通过后即可管理服饰和查看经营数据。', 'Once approved, you can manage garments and view your stats.')" />
      <SubscriptionSummary v-if="account.status === 'approved'" :key="summaryKey" />
      <div class="overview-grid">
        <section class="overview-panel">
          <h2>{{ at('账号信息', 'Account information') }}</h2>
          <dl class="account-facts">
            <div><dt>{{ at('品牌名称', 'Brand name') }}</dt><dd>{{ account.merchant.brandName }}</dd></div>
            <div><dt>{{ at('账号状态', 'Account status') }}</dt><dd>{{ statusLabels[account.status] || account.status }}</dd></div>
            <div><dt>{{ at('服饰格位', 'Garment slots') }}</dt><dd>{{ account.status !== 'approved' ? '—' : at(`${displayCount ?? '待加载'} / ${account.merchant.slotQuota === 0 ? '不限' : account.merchant.slotQuota}`, `${displayCount ?? 'Loading'} / ${account.merchant.slotQuota === 0 ? 'Unlimited' : account.merchant.slotQuota}`) }}</dd></div>
            <div><dt>{{ at('积分余额', 'Points balance') }}</dt><dd>{{ account.status !== 'approved' ? '—' : !points ? at('待加载', 'Loading') : points.sponsored || points.balance === null ? at('平台结算', 'Billed to platform') : fmtPoints(points.balance) }}</dd></div>
            <div><dt>{{ at('试穿总时长', 'Total try-on time') }}</dt><dd>{{ account.status !== 'approved' ? '—' : points ? fmtDuration(points.usageMs) : at('待加载', 'Loading') }}</dd></div>
            <div><dt>{{ at('店铺位置', 'Store location') }}</dt><dd>{{ account.merchant.shopLocation || at('未填写', 'Not provided') }}</dd></div>
          </dl>
          <LoadError v-if="pointsError" :message="pointsError" @retry="reload(true)" />
          <div v-if="account.status === 'approved'" class="panel-actions">
            <el-button v-if="!points?.sponsored" link type="primary" class="panel-action" @click="router.push('/merchant/points')">{{ at('积分充值', 'Recharge points') }}</el-button>
            <el-button link class="panel-action" @click="router.push('/merchant/profile')">{{ at('修改资料', 'Edit profile') }}</el-button>
          </div>
        </section>
        <section class="overview-panel">
          <h2>{{ at('待办提醒', 'To-do reminders') }}</h2>
          <LoadError v-if="garmentsError" :message="garmentsError" @retry="reload" />
          <div v-if="points?.hidden" class="todo-row">
            <div><strong>{{ at('余额不足', 'Low balance') }}</strong><p>{{ at('低于', 'Below') }} {{ fmtPoints(points.hideThreshold) }} {{ at('积分，服饰已暂停展示', 'points. Garments are hidden on devices.') }}</p></div>
            <el-button link type="primary" class="todo-action" @click="router.push('/merchant/points')">{{ at('充值', 'Recharge') }}</el-button>
          </div>
          <div v-if="rejected" class="todo-row">
            <div><strong>{{ at('服饰未通过', 'Garments rejected') }}</strong><p>{{ rejected }} {{ at('件服饰待处理', 'garment(s) need attention') }}</p></div>
            <el-button link type="primary" class="todo-action" @click="router.push('/merchant/garments?status=rejected')">{{ at('查看', 'View') }}</el-button>
          </div>
          <div v-if="reviewing" class="todo-row">
            <div><strong>{{ at('服饰训练中', 'Garments in training') }}</strong><p>{{ reviewing }} {{ at('件服饰等待训练完成', 'garment(s) awaiting training') }}</p></div>
            <el-button link type="primary" class="todo-action" @click="router.push('/merchant/garments?status=reviewing')">{{ at('查看', 'View') }}</el-button>
          </div>
          <el-empty v-if="!loading && !hasTodo && !garmentsError && !pointsError && account.status === 'approved'"
            :description="at('暂无待办事项', 'Nothing to do')" :image-size="48" />
          <p v-if="account.status !== 'approved'" class="muted">{{ at('账号审核通过后显示待办事项', 'To-do items appear after account approval') }}</p>
        </section>
        <section class="overview-panel">
          <h2>{{ at('经营对比表', 'Business comparison') }}</h2>
          <LoadError v-if="reportError" :message="reportError" @retry="reload" />
          <table v-else-if="report" class="comparison-table">
            <thead><tr><th>{{ at('数据指标', 'Metric') }}</th><th>{{ at('昨日', 'Yesterday') }}</th><th>{{ at('今日', 'Today') }}</th><th>{{ at('变化', 'Change') }}</th></tr></thead>
            <tbody><tr v-for="item in comparisons" :key="item.key">
              <th>{{ item.label }}</th>
              <td>{{ item.duration ? fmtDuration(item.previous) : item.previous }}</td>
              <td>{{ item.duration ? fmtDuration(item.today) : item.today }}</td>
              <td :class="{ increase: item.change > 0 }">{{ item.change > 0 ? '+' : item.change < 0 ? '−' : '' }}{{ item.duration ? fmtDuration(Math.abs(item.change)) : Math.abs(item.change) }}</td>
            </tr></tbody>
          </table>
          <p v-else-if="!loading" class="muted">{{ at('暂无统计数据', 'No stats yet') }}</p>
        </section>
        <section class="overview-panel">
          <h2>{{ at('热门款数据表', 'Top styles') }} <span>{{ at('近 7 日前三', 'Top 3 in the last 7 days') }}</span></h2>
          <p v-if="reportError" class="muted">{{ at('统计暂不可用', 'Stats currently unavailable') }}</p>
          <ol v-else-if="popular.length" class="popular-list">
            <li v-for="(item, index) in popular" :key="item.garmentId">
              <span class="rank">{{ index + 1 }}</span>
              <img v-if="garmentMap.get(item.garmentId)" :src="mediaUrl(garmentMap.get(item.garmentId)?.imagePath)"
                :alt="item.garmentTitle" loading="lazy" />
              <div class="popular-title"><strong :title="item.garmentTitle">{{ item.garmentTitle || at(`服饰 #${item.garmentId}`, `Garment #${item.garmentId}`) }}</strong>
                <span>{{ item.tryonCount }} {{ at('次试穿 ·', 'try-ons ·') }} {{ item.redeemCount }} {{ at('件核销', 'redeemed') }}</span></div>
            </li>
          </ol>
          <el-empty v-else-if="!loading && report" :description="at('暂无试穿记录', 'No try-ons yet')" :image-size="48" />
        </section>
      </div>
      <div v-if="report" class="overview-charts">
        <section><h2>{{ at('近 7 日每日试穿次数', 'Daily try-ons over the last 7 days') }}</h2><StatsChart :data="tryonDays" :label="at('试穿次数', 'Try-ons')" kind="bar" /></section>
        <section><h2>{{ at('近 7 日核销趋势', 'Redemptions over the last 7 days') }}</h2><StatsChart :data="redeemDays" :label="at('核销件数', 'Items redeemed')" /></section>
      </div>
      <div class="overview-footer muted"><span>{{ at('账号：', 'Account:') }}{{ account.username }}</span><span>{{ at('注册时间：', 'Registered at:') }}{{ fmtTime(account.createdAt) }}</span></div>
    </template>
    <el-skeleton v-else-if="loading" :rows="8" animated />
  </div>
</template>

<style scoped>
.overview-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 20px; }
.overview-grid { display: grid; grid-template-columns: 1fr 1fr 1.2fr 1.15fr; gap: 16px; }
.overview-panel { min-width: 0; padding: 6px 20px 20px; border: 1px solid var(--glass-border);
  border-radius: 20px; background: var(--glass-bg); box-shadow: var(--glass-shadow);
  -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); }
h2 { font-size: 16px; line-height: 24px; font-weight: 600; margin: 0; padding: 14px 0; }
.overview-panel h2 { border-bottom: 1px solid var(--glass-hairline); margin-bottom: 12px; }
h2 span { display: inline; font-size: 12px; color: var(--el-text-color-secondary); font-weight: 400; }
.account-facts { margin: 0; font-size: 13px; }
.account-facts > div { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; padding: 7px 0; }
dt { color: var(--el-text-color-secondary); flex: none; }
dd { margin: 0; text-align: right; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.panel-actions { display: flex; flex-wrap: wrap; gap: 12px; border-top: 1px solid var(--el-border-color-lighter); margin-top: 8px; padding-top: 12px; }
.panel-actions .el-button + .el-button { margin: 0; }
.panel-actions .panel-action.el-button.is-link,
.todo-row .todo-action.el-button.is-link { min-height: 44px; padding: 0 8px; }
.todo-row { display: flex; justify-content: space-between; gap: 8px; font-size: 13px; padding: 12px 0; border-bottom: 1px solid var(--glass-hairline); }
.todo-row .todo-action { flex: 0 0 auto; white-space: nowrap; }
.todo-row strong { font-weight: 500; }
.todo-row p { margin: 6px 0 0; line-height: 1.6; color: var(--el-text-color-secondary); }
.comparison-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.comparison-table th, .comparison-table td { padding: 10px 4px; border-bottom: 1px solid var(--el-border-color-lighter); text-align: right; font-variant-numeric: tabular-nums; }
.comparison-table th { font-weight: 400; color: var(--el-text-color-secondary); }
.comparison-table th:first-child { text-align: left; }
.comparison-table td { white-space: nowrap; }
.increase { color: var(--el-color-primary); }
.popular-list { list-style: none; margin: 0; padding: 0; }
.popular-list li { display: flex; align-items: center; gap: 10px; padding: 12px 0; border-bottom: 1px solid var(--el-border-color-lighter); }
.rank { color: var(--el-text-color-secondary); font-size: 13px; flex: none; }
.popular-list img { width: 36px; height: 46px; object-fit: contain; background: var(--el-fill-color-light); }
.popular-title { min-width: 0; }
.popular-title strong { display: block; font-size: 13px; font-weight: 400; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.popular-title span { display: block; margin-top: 6px; color: var(--el-text-color-secondary); font-size: 12px; }
.overview-charts { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 32px; padding: 24px 0; border-bottom: 1px solid var(--glass-edge); }
.overview-charts section { min-width: 0; }
.overview-footer { display: flex; flex-wrap: wrap; gap: 12px 24px; padding: 20px 0; }
@media (max-width: 1350px) { .overview-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 600px) {
  .overview-grid, .overview-charts { grid-template-columns: minmax(0, 1fr); }
  .overview-panel { padding: 4px 16px 16px; }
  .overview-toolbar .muted { font-size: 12px; }
}
</style>
