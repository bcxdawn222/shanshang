<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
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
const stateNames: Record<string, string> = { active: '发放中', scheduled: '待发放', exhausted: '已领完', stopped: '已停发', expired: '已结束' };
const collectionName = (key: string) => key === 'all' ? '全部品类' : COLLECTIONS.find(item => item.key === key)?.label;
const formatDate = (value: number) => new Date(value).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' });
const timeLabel = (value: number) => times.find(item => item.value === value)?.label ?? '';
const required = { required: true, message: '请填写优惠名称', trigger: 'blur' };
let loadSeq = 0;
async function load() {
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const list = await getCoupons();
    if (seq !== loadSeq) return;
    coupons.value = list; error.value = '';
  }
  catch (err) { if (seq === loadSeq) error.value = err instanceof Error ? err.message : '加载失败'; }
  finally { if (seq === loadSeq) loading.value = false; }
}
async function create() {
  if (saving.value) return;
  saving.value = true;
  try {
    if (!(await formRef.value?.validate().catch(() => false))) return;
    if (!dates.value?.[0] || !dates.value[1]) { ElMessage.warning('请选择发放日期'); return; }
    const startsAt = shanghaiWallToUtcMs(dates.value[0]);
    const endsAt = shanghaiWallToUtcMs(dates.value[1]);
    if (endsAt <= startsAt) { ElMessage.warning('发放结束时间必须晚于开始时间'); return; }
    if (!form.weekdays.length) { ElMessage.warning('请至少选择一个适用星期'); return; }
    if (form.endMinute <= form.startMinute) { ElMessage.warning('适用结束时刻必须晚于开始时刻'); return; }
    if (typeof form.minSpend !== 'number' || !Number.isFinite(form.minSpend) || form.minSpend < 0) {
      ElMessage.warning('请填写有效的满额门槛'); return;
    }
    if (form.kind === 'discount') {
      if (typeof form.discount !== 'number' || !Number.isFinite(form.discount) || form.discount < 0.1 || form.discount > 9.9) {
        ElMessage.warning('请填写 0.1 ~ 9.9 之间的有效折扣'); return;
      }
    } else if (typeof form.amount !== 'number' || !Number.isFinite(form.amount) || form.amount < 0.01) {
      ElMessage.warning('请填写有效的优惠金额'); return;
    }
    if (typeof form.totalCount !== 'number' || !Number.isInteger(form.totalCount) || form.totalCount < 1) {
      ElMessage.warning('请填写有效的发放总量'); return;
    }
    if (typeof form.validDays !== 'number' || !Number.isInteger(form.validDays) || form.validDays < 1) {
      ElMessage.warning('请填写有效的领取后有效天数'); return;
    }
    const body: CouponInput = { name: form.name, kind: form.kind,
      amountFen: form.kind === 'discount' ? 0 : Math.round(form.amount * 100),
      minSpendFen: Math.round(form.minSpend * 100),
      discount: form.kind === 'discount' ? Math.round(form.discount * 10) : 100,
      totalCount: form.totalCount, validDays: form.validDays, collectionKey: form.collectionKey,
      startsAt, endsAt, weekdays: form.weekdays,
      startMinute: form.startMinute, endMinute: form.endMinute };
    await api('merchant/coupons', { method: 'POST', body });
    ElMessage.success('优惠券已创建');
    form.name = '';
    await load();
  } catch (err) { ElMessage.error(err instanceof Error ? err.message : '创建失败'); }
  finally { saving.value = false; }
}
const isEnded = (coupon: Coupon) =>
  coupon.state === 'expired' || coupon.state === 'exhausted' || coupon.endsAt <= Date.now() || coupon.issuedCount >= coupon.totalCount;
async function toggle(coupon: Coupon) {
  if (togglingId.value !== null) return;
  if (isEnded(coupon)) {
    ElMessage.info('该优惠券已结束或已领完，已刷新列表');
    await load();
    return;
  }
  togglingId.value = coupon.id;
  try {
    const res = await api(`merchant/coupons/${coupon.id}`, { method: 'PATCH', body: { enabled: !coupon.enabled } }) as { item?: Coupon };
    const nextState = res?.item?.state;
    if (coupon.enabled) ElMessage.success('已停止新券发放，已领取的券仍可使用');
    else if (nextState === 'active' || nextState === 'scheduled') ElMessage.success('已恢复发放');
    else ElMessage.info(nextState && stateNames[nextState] ? `当前状态：${stateNames[nextState]}` : '状态已更新');
    await load();
  } catch (err) { ElMessage.error(err instanceof Error ? err.message : '操作失败'); }
  finally { togglingId.value = null; }
}
onMounted(load);
</script>

<template>
  <section class="coupon-create">
    <h2><el-icon><Ticket /></el-icon>新建优惠券</h2>
    <el-form ref="formRef" :model="form" label-position="top" class="coupon-form">
      <el-form-item label="优惠名称" prop="name" :rules="[required]">
        <el-input v-model.trim="form.name" maxlength="40" placeholder="如：秋季上新" aria-label="优惠名称" />
      </el-form-item>
      <el-form-item label="优惠类型">
        <el-select v-model="form.kind" aria-label="优惠类型">
          <el-option label="满减券" value="reduce" /><el-option label="折扣券" value="discount" /><el-option label="体验券" value="experience" />
        </el-select>
      </el-form-item>
      <el-form-item label="满额门槛（元）">
        <el-input-number v-model="form.minSpend" :min="0" :max="1000000" :precision="2" :step="10" aria-label="满额门槛" />
      </el-form-item>
      <el-form-item v-if="form.kind === 'discount'" label="折扣（折）">
        <el-input-number v-model="form.discount" :min="0.1" :max="9.9" :precision="1" :step="0.1" aria-label="折扣" />
      </el-form-item>
      <el-form-item v-else :label="form.kind === 'experience' ? '体验优惠金额（元）' : '核减金额（元）'">
        <el-input-number v-model="form.amount" :min="0.01" :max="1000000" :precision="2" :step="5" aria-label="优惠金额" />
      </el-form-item>
      <el-form-item label="发放总量">
        <el-input-number v-model="form.totalCount" :min="1" :max="1000000" :precision="0" aria-label="发放总量" />
      </el-form-item>
      <el-form-item label="领取后有效天数">
        <el-input-number v-model="form.validDays" :min="1" :max="366" :precision="0" aria-label="领取后有效天数" />
      </el-form-item>
      <el-form-item label="适用品类">
        <el-select v-model="form.collectionKey" aria-label="适用品类">
          <el-option label="全部品类" value="all" /><el-option v-for="item in COLLECTIONS" :key="item.key" :label="item.label" :value="item.key" />
        </el-select>
      </el-form-item>
      <el-form-item label="领取方式"><el-input model-value="设备扫码" readonly aria-label="领取方式" /></el-form-item>
      <el-form-item label="发放日期（北京时间）" class="wide">
        <el-date-picker v-model="dates" type="datetimerange" range-separator="至" start-placeholder="开始时间" end-placeholder="结束时间" aria-label="发放日期" />
      </el-form-item>
      <el-form-item label="适用星期" class="wide">
        <el-checkbox-group v-model="form.weekdays" aria-label="适用星期">
          <el-checkbox v-for="(name,index) in ['一','二','三','四','五','六','日']" :key="index" :value="index + 1">周{{ name }}</el-checkbox>
        </el-checkbox-group>
      </el-form-item>
      <el-form-item label="适用时段（北京时间）" class="wide">
        <div class="time-selects">
          <el-select v-model="form.startMinute" aria-label="适用开始时刻">
            <el-option v-for="time in times.slice(0,48)" :key="time.value" :label="time.label" :value="time.value" />
          </el-select><span>至</span>
          <el-select v-model="form.endMinute" aria-label="适用结束时刻">
            <el-option v-for="time in times.slice(1)" :key="time.value" :label="time.label" :value="time.value" />
          </el-select>
        </div>
      </el-form-item>
      <div class="form-actions wide">
        <el-button type="primary" :icon="Check" :loading="saving" @click="create">保存优惠券</el-button>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
      </div>
    </el-form>
  </section>
  <section class="coupon-list">
    <h2>优惠券列表</h2>
    <LoadError v-if="error" :message="error" :loading="loading" @retry="load" />
    <el-table v-else v-loading="loading" :data="coupons" max-height="400" empty-text="暂无优惠券">
      <el-table-column prop="name" label="券名称" min-width="130" show-overflow-tooltip />
      <el-table-column prop="rule" label="优惠规则" min-width="180" show-overflow-tooltip />
      <el-table-column label="适用品类" width="110"><template #default="{ row }">{{ collectionName(row.collectionKey) }}</template></el-table-column>
      <el-table-column prop="claimMethod" label="领取方式" width="100" />
      <el-table-column label="领取 / 总量" width="110"><template #default="{ row }">{{ row.issuedCount }} / {{ row.totalCount }}</template></el-table-column>
      <el-table-column prop="redeemedCount" label="已核销" width="80" />
      <el-table-column label="发放日期" min-width="170"><template #default="{ row }">{{ formatDate(row.startsAt) }} — {{ formatDate(row.endsAt) }}</template></el-table-column>
      <el-table-column label="适用时间" min-width="200"><template #default="{ row }">
        周{{ row.weekdays.map((d: number) => '一二三四五六日'[d - 1]).join('、') }}<br />{{ timeLabel(row.startMinute) }} — {{ timeLabel(row.endMinute) }}
      </template></el-table-column>
      <el-table-column label="状态" width="100"><template #default="{ row }"><el-tag :type="row.state === 'active' ? 'success' : 'info'">{{ stateNames[row.state] }}</el-tag></template></el-table-column>
      <el-table-column label="操作" width="90"><template #default="{ row }">
        <el-button v-if="!isEnded(row)" link :type="row.enabled ? 'warning' : 'primary'" :loading="togglingId === row.id" :disabled="togglingId !== null" @click="toggle(row)">{{ row.enabled ? '停发' : '恢复' }}</el-button>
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
