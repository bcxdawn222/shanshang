<script setup lang="ts">
import { at, trCollection } from '../../i18n';
import { computed, onMounted, reactive, ref } from 'vue';
import { Check, Refresh, Ticket } from '@element-plus/icons-vue';
import { ElMessage, type FormInstance } from 'element-plus';
import { api } from '../../api.js';
import { COLLECTIONS, getCoupons, type Coupon, type CouponInput } from '../../merchandisingApi.ts';
import LoadError from '../LoadError.vue';

const formRef = ref<FormInstance>();
const coupons = ref<Coupon[]>([]);
const loading = ref(false);
const saving = ref(false);
const togglingId = ref<number | null>(null);
const error = ref('');
const SHANGHAI_OFFSET_MS = 8 * 3600_000;
function utcMsToShanghaiWall(ms: number): Date {
  const sh = new Date(ms + SHANGHAI_OFFSET_MS);
  return new Date(sh.getUTCFullYear(), sh.getUTCMonth(), sh.getUTCDate(), sh.getUTCHours(), sh.getUTCMinutes(), sh.getUTCSeconds(), sh.getUTCMilliseconds());
}
function shanghaiWallToUtcMs(d: Date): number {
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()) - SHANGHAI_OFFSET_MS;
}
const dates = ref<[Date, Date]>([utcMsToShanghaiWall(Date.now()), utcMsToShanghaiWall(Date.now() + 30 * 86400000)]);
const form = reactive({ name: '', kind: 'reduce' as CouponInput['kind'], amount: 20, minSpend: 100,
  discount: 9, totalCount: 100, validDays: 7, collectionKey: 'all',
  weekdays: [1, 2, 3, 4, 5, 6, 7], startMinute: 0, endMinute: 1440 });
const times = Array.from({ length: 49 }, (_, index) => ({ value: index * 30,
  label: `${String(Math.floor(index / 2)).padStart(2, '0')}:${index % 2 ? '30' : '00'}` }));
const stateNames = computed<Record<string, string>>(() => ({ active: at('发放中', 'Active'), scheduled: at('待发放', 'Scheduled'), exhausted: at('已领完', 'Fully claimed'), stopped: at('已停发', 'Paused'), expired: at('已结束', 'Ended') }));
const collectionName = (key: string) => key === 'all' ? at('全部品类', 'All categories') : trCollection(key);
const weekdays = computed(() => [at('周一', 'Mon'), at('周二', 'Tue'), at('周三', 'Wed'), at('周四', 'Thu'),
  at('周五', 'Fri'), at('周六', 'Sat'), at('周日', 'Sun')]);
const formatDate = (value: number) => new Date(value).toLocaleDateString(at('zh-CN', 'en-US'), { timeZone: 'Asia/Shanghai' });
const timeLabel = (value: number) => times.find(item => item.value === value)?.label ?? '';
const required = computed(() => ({ required: true, message: at('请填写优惠名称', 'Enter a coupon name'), trigger: 'blur' }));
let loadSeq = 0;
async function load() {
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const list = await getCoupons();
    if (seq !== loadSeq) return;
    coupons.value = list; error.value = '';
  }
  catch (err) { if (seq === loadSeq) error.value = err instanceof Error ? err.message : at('加载失败', 'Failed to load'); }
  finally { if (seq === loadSeq) loading.value = false; }
}
async function create() {
  if (saving.value) return;
  saving.value = true;
  try {
    if (!(await formRef.value?.validate().catch(() => false))) return;
    if (!dates.value?.[0] || !dates.value[1]) { ElMessage.warning(at('请选择发放日期', 'Select the distribution dates')); return; }
    const startsAt = shanghaiWallToUtcMs(dates.value[0]);
    const endsAt = shanghaiWallToUtcMs(dates.value[1]);
    if (endsAt <= startsAt) { ElMessage.warning(at('发放结束时间必须晚于开始时间', 'Distribution must end after it starts')); return; }
    if (!form.weekdays.length) { ElMessage.warning(at('请至少选择一个适用星期', 'Select at least one day of the week')); return; }
    if (form.endMinute <= form.startMinute) { ElMessage.warning(at('适用结束时刻必须晚于开始时刻', 'The eligible hours must end after they start')); return; }
    if (typeof form.minSpend !== 'number' || !Number.isFinite(form.minSpend) || form.minSpend < 0) {
      ElMessage.warning(at('请填写有效的满额门槛', 'Enter a valid minimum spend')); return;
    }
    if (form.kind === 'discount') {
      if (typeof form.discount !== 'number' || !Number.isFinite(form.discount) || form.discount < 0.1 || form.discount > 9.9) {
        ElMessage.warning(at('请填写 0.1 ~ 9.9 之间的有效折扣', 'Enter a discount multiplier from 0.1 to 9.9')); return;
      }
    } else if (typeof form.amount !== 'number' || !Number.isFinite(form.amount) || form.amount < 0.01) {
      ElMessage.warning(at('请填写有效的优惠金额', 'Enter a valid discount amount')); return;
    }
    if (typeof form.totalCount !== 'number' || !Number.isInteger(form.totalCount) || form.totalCount < 1) {
      ElMessage.warning(at('请填写有效的发放总量', 'Enter a valid coupon quantity')); return;
    }
    if (typeof form.validDays !== 'number' || !Number.isInteger(form.validDays) || form.validDays < 1) {
      ElMessage.warning(at('请填写有效的领取后有效天数', 'Enter a valid number of days after claiming')); return;
    }
    const body: CouponInput = { name: form.name, kind: form.kind,
      amountFen: form.kind === 'discount' ? 0 : Math.round(form.amount * 100),
      minSpendFen: Math.round(form.minSpend * 100),
      discount: form.kind === 'discount' ? Math.round(form.discount * 10) : 100,
      totalCount: form.totalCount, validDays: form.validDays, collectionKey: form.collectionKey,
      startsAt, endsAt, weekdays: form.weekdays,
      startMinute: form.startMinute, endMinute: form.endMinute };
    await api('merchant/coupons', { method: 'POST', body });
    ElMessage.success(at('优惠券已创建', 'Coupon created'));
    form.name = '';
    await load();
  } catch (err) { ElMessage.error(err instanceof Error ? err.message : at('创建失败', 'Failed to create coupon')); }
  finally { saving.value = false; }
}
const isEnded = (coupon: Coupon) =>
  coupon.state === 'expired' || coupon.state === 'exhausted' || coupon.endsAt <= Date.now() || coupon.issuedCount >= coupon.totalCount;
async function toggle(coupon: Coupon) {
  if (togglingId.value !== null) return;
  if (isEnded(coupon)) {
    ElMessage.info(at('该优惠券已结束或已领完，已刷新列表', 'This coupon has ended or is fully claimed. The list has been refreshed.'));
    await load();
    return;
  }
  togglingId.value = coupon.id;
  try {
    const res = await api(`merchant/coupons/${coupon.id}`, { method: 'PATCH', body: { enabled: !coupon.enabled } }) as { item?: Coupon };
    const nextState = res?.item?.state;
    if (coupon.enabled) ElMessage.success(at('已停止新券发放，已领取的券仍可使用', 'Distribution paused. Claimed coupons can still be redeemed.'));
    else if (nextState === 'active' || nextState === 'scheduled') ElMessage.success(at('已恢复发放', 'Distribution resumed'));
    else ElMessage.info(nextState && stateNames.value[nextState] ? at(`当前状态：${stateNames.value[nextState]}`, `Current status: ${stateNames.value[nextState]}`) : at('状态已更新', 'Status updated'));
    await load();
  } catch (err) { ElMessage.error(err instanceof Error ? err.message : at('操作失败', 'Action failed')); }
  finally { togglingId.value = null; }
}
onMounted(load);
</script>

<template>
  <section class="coupon-create">
    <h2><el-icon><Ticket /></el-icon>{{ at('新建优惠券', 'New coupon') }}</h2>
    <el-form ref="formRef" :model="form" label-position="top" class="coupon-form">
      <el-form-item :label="at('优惠名称', 'Coupon name')" prop="name" :rules="[required]">
        <el-input v-model.trim="form.name" maxlength="40" :placeholder="at('如：秋季上新', 'e.g. Fall arrivals')" :aria-label="at('优惠名称', 'Coupon name')" />
      </el-form-item>
      <el-form-item :label="at('优惠类型', 'Coupon type')">
        <el-select v-model="form.kind" :aria-label="at('优惠类型', 'Coupon type')">
          <el-option :label="at('满减券', 'Spend-and-save coupon')" value="reduce" /><el-option :label="at('折扣券', 'Percentage discount')" value="discount" /><el-option :label="at('体验券', 'Experience coupon')" value="experience" />
        </el-select>
      </el-form-item>
      <el-form-item :label="at('满额门槛（元）', 'Minimum spend (CNY)')">
        <el-input-number v-model="form.minSpend" :min="0" :max="1000000" :precision="2" :step="10" :aria-label="at('满额门槛', 'Minimum spend')" />
      </el-form-item>
      <el-form-item v-if="form.kind === 'discount'" :label="at('折扣（折）', 'Discount multiplier (out of 10)')">
        <el-input-number v-model="form.discount" :min="0.1" :max="9.9" :precision="1" :step="0.1" :aria-label="at('折扣', 'Discount')" />
      </el-form-item>
      <el-form-item v-else :label="form.kind === 'experience' ? at('体验优惠金额（元）', 'Experience discount (CNY)') : at('核减金额（元）', 'Discount amount (CNY)')">
        <el-input-number v-model="form.amount" :min="0.01" :max="1000000" :precision="2" :step="5" :aria-label="at('优惠金额', 'Discount amount')" />
      </el-form-item>
      <el-form-item :label="at('发放总量', 'Total coupons')">
        <el-input-number v-model="form.totalCount" :min="1" :max="1000000" :precision="0" :aria-label="at('发放总量', 'Total coupons')" />
      </el-form-item>
      <el-form-item :label="at('领取后有效天数', 'Valid days after claiming')">
        <el-input-number v-model="form.validDays" :min="1" :max="366" :precision="0" :aria-label="at('领取后有效天数', 'Valid days after claiming')" />
      </el-form-item>
      <el-form-item :label="at('适用品类', 'Eligible categories')">
        <el-select v-model="form.collectionKey" :aria-label="at('适用品类', 'Eligible categories')">
          <el-option :label="at('全部品类', 'All categories')" value="all" /><el-option v-for="item in COLLECTIONS" :key="item.key" :label="trCollection(item.key)" :value="item.key" />
        </el-select>
      </el-form-item>
      <el-form-item :label="at('领取方式', 'How to claim')"><el-input :model-value="at('设备扫码', 'Scan on device')" readonly :aria-label="at('领取方式', 'How to claim')" /></el-form-item>
      <el-form-item :label="at('发放日期（北京时间）', 'Distribution dates (Beijing time)')" class="wide">
        <el-date-picker v-model="dates" type="datetimerange" :range-separator="at('至', 'to')" :start-placeholder="at('开始时间', 'Start time')" :end-placeholder="at('结束时间', 'End time')" :aria-label="at('发放日期', 'Distribution dates')" />
      </el-form-item>
      <el-form-item :label="at('适用星期', 'Eligible days')" class="wide">
        <el-checkbox-group v-model="form.weekdays" :aria-label="at('适用星期', 'Eligible days')">
          <el-checkbox v-for="(name, index) in weekdays" :key="index" :value="index + 1">{{ name }}</el-checkbox>
        </el-checkbox-group>
      </el-form-item>
      <el-form-item :label="at('适用时段（北京时间）', 'Eligible hours (Beijing time)')" class="wide">
        <div class="time-selects">
          <el-select v-model="form.startMinute" :aria-label="at('适用开始时刻', 'Eligible hours start')">
            <el-option v-for="time in times.slice(0,48)" :key="time.value" :label="time.label" :value="time.value" />
          </el-select><span>{{ at('至', 'to') }}</span>
          <el-select v-model="form.endMinute" :aria-label="at('适用结束时刻', 'Eligible hours end')">
            <el-option v-for="time in times.slice(1)" :key="time.value" :label="time.label" :value="time.value" />
          </el-select>
        </div>
      </el-form-item>
      <div class="form-actions wide">
        <el-button type="primary" :icon="Check" :loading="saving" @click="create">{{ at('保存优惠券', 'Save coupon') }}</el-button>
        <el-button :icon="Refresh" :loading="loading" @click="load">{{ at('刷新', 'Refresh') }}</el-button>
      </div>
    </el-form>
  </section>
  <section class="coupon-list">
    <h2>{{ at('优惠券列表', 'Coupons') }}</h2>
    <LoadError v-if="error" :message="error" :loading="loading" @retry="load" />
    <el-table v-else v-loading="loading" :data="coupons" max-height="400" :empty-text="at('暂无优惠券', 'No coupons yet')">
      <el-table-column prop="name" :label="at('券名称', 'Coupon name')" min-width="130" show-overflow-tooltip />
      <el-table-column prop="rule" :label="at('优惠规则', 'Discount terms')" min-width="180" show-overflow-tooltip />
      <el-table-column :label="at('适用品类', 'Eligible categories')" width="110"><template #default="{ row }">{{ collectionName(row.collectionKey) }}</template></el-table-column>
      <el-table-column :label="at('领取方式', 'How to claim')" width="100">
        <template #default="{ row }">{{ at(row.claimMethod, 'Scan on device') }}</template>
      </el-table-column>
      <el-table-column :label="at('领取 / 总量', 'Claimed / Total')" width="110"><template #default="{ row }">{{ row.issuedCount }} / {{ row.totalCount }}</template></el-table-column>
      <el-table-column prop="redeemedCount" :label="at('已核销', 'Redeemed')" width="80" />
      <el-table-column :label="at('发放日期', 'Distribution dates')" min-width="170"><template #default="{ row }">{{ formatDate(row.startsAt) }} — {{ formatDate(row.endsAt) }}</template></el-table-column>
      <el-table-column :label="at('适用时间', 'Eligible times')" min-width="200"><template #default="{ row }">
        {{ row.weekdays.map((d: number) => weekdays[d - 1]).join(at('、', ', ')) }}<br />{{ timeLabel(row.startMinute) }} — {{ timeLabel(row.endMinute) }}
      </template></el-table-column>
      <el-table-column :label="at('状态', 'Status')" width="100"><template #default="{ row }"><el-tag :type="row.state === 'active' ? 'success' : 'info'">{{ stateNames[row.state] }}</el-tag></template></el-table-column>
      <el-table-column :label="at('操作', 'Actions')" width="90"><template #default="{ row }">
        <el-button v-if="!isEnded(row)" link :type="row.enabled ? 'warning' : 'primary'" :loading="togglingId === row.id" :disabled="togglingId !== null" @click="toggle(row)">{{ row.enabled ? at('停发', 'Pause') : at('恢复', 'Resume') }}</el-button>
        <span v-else class="muted">—</span>
      </template></el-table-column>
    </el-table>
  </section>
</template>
<style scoped>
.coupon-create,.coupon-list { padding-bottom: 28px; margin-bottom: 28px; border-bottom: 1px solid var(--glass-edge); min-width: 0; }
h2 { display: flex; align-items: center; gap: 8px; font-size: 16px; font-weight: 500; margin: 0 0 24px; }
.coupon-form { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); column-gap: 24px; }
.coupon-form .el-input-number,.coupon-form :deep(.el-select),.coupon-form :deep(.el-date-editor) { width: 100%; min-width: 0; max-width: 100%; }
.wide { grid-column: span 2; }.form-actions { display: flex; align-items: end; justify-content: flex-end; padding-bottom: 18px; }
.time-selects { display: flex; gap: 12px; align-items: center; width: 100%; }
.coupon-form :deep(.el-checkbox) { margin-right: 14px; }
@media(max-width: 1100px) { .coupon-form { grid-template-columns: repeat(2,minmax(0,1fr)); gap: 0 16px; } }
@media(max-width: 560px) { .coupon-form { grid-template-columns: minmax(0,1fr); }.wide { grid-column: span 1; }
 .coupon-form :deep(.el-date-editor) { width: 100%; min-width: 0; }.time-selects { gap: 6px; }.form-actions { justify-content: start; } }
</style>
