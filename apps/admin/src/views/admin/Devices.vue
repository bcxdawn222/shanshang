<template>
  <div>
    <div class="page-head">
      <span class="muted">{{ at('新设备开机后屏幕上会显示 8 位设备码，绑定后可通过「使用开关」随时控制单台设备能否使用系统', 'New kiosks display an 8-character code on boot. Once bound, control access, sizing, and default locale per device.') }}</span>
    </div>
    <div class="page-head">
      <div class="filters">
        <el-radio-group v-model="status" :aria-label="at('设备状态', 'Device Status')">
          <el-radio-button v-for="o in STATUS_OPTIONS" :key="o.value" :value="o.value">{{ at(o.label, o.enLabel) }}</el-radio-button>
        </el-radio-group>
        <el-radio-group v-model="online" :aria-label="at('在线状态', 'Online Status')">
          <el-radio-button v-for="o in ONLINE_OPTIONS" :key="o.value" :value="o.value">{{ at(o.label, o.enLabel) }}</el-radio-button>
        </el-radio-group>
        <!-- 统计按全量设备算，不受筛选影响 -->
        <span class="muted stats" aria-live="polite">
          {{ at(`共 ${stats.total} 台 · 在线 ${stats.online} 台 · 待绑定 ${stats.pending} 台`, `Total ${stats.total} · Online ${stats.online} · Pending ${stats.pending}`) }}
        </span>
      </div>
      <div class="head-actions">
        <el-input
          v-model="keyword"
          class="search"
          clearable
          :prefix-icon="Search"
          :placeholder="at('设备码 / 名称 / 摆放地点', 'Code / Name / Location')"
          :aria-label="at('设备码 / 名称 / 摆放地点', 'Code / Name / Location')"
        />
        <el-checkbox v-model="autoRefresh">{{ at('每10秒刷新', 'Auto 10s') }}</el-checkbox>
        <el-button :icon="Refresh" :loading="loading" @click="refreshAll">{{ at('刷新', 'Refresh') }}</el-button>
        <el-button type="primary" @click="openBind()">{{ at('绑定设备', 'Bind Device') }}</el-button>
      </div>
    </div>

    <LoadError v-if="loadError" :message="loadError" :loading="loading" @retry="refreshAll" />
    <template v-else>
      <el-table class="devices-table" v-loading="loading" :data="filtered" border stripe>
        <template #empty>
          <el-empty :image-size="80" :description="emptyText(at('暂无设备', 'No devices'))" />
        </template>
        <el-table-column prop="code" :label="at('设备码', 'Code')" width="120">
          <template #default="{ row }"><code>{{ row.code }}</code></template>
        </el-table-column>
        <el-table-column :label="at('名称', 'Name')" min-width="120">
          <template #default="{ row }">{{ row.name || '-' }}</template>
        </el-table-column>
        <el-table-column :label="at('所属商户', 'Merchant')" min-width="150">
          <template #default="{ row }">{{ row.merchantAccount ? `${row.merchantName} (${row.merchantAccount})` : at('全平台展示', 'All Platform') }}</template>
        </el-table-column>
        <el-table-column :label="at('广告机标识', 'Kiosk ID')" width="140">
          <template #default="{ row }"><code>{{ row.shellCode || '-' }}</code></template>
        </el-table-column>
        <el-table-column :label="at('摆放地点', 'Location')" min-width="140">
          <template #default="{ row }">{{ row.location || '-' }}</template>
        </el-table-column>
        <el-table-column prop="lastSeenIp" :label="at('出口 IP', 'Egress IP')" min-width="145">
          <template #default="{ row }"><code>{{ row.lastSeenIp || '-' }}</code></template>
        </el-table-column>
        <el-table-column :label="at('状态', 'Status')" width="95" align="center">
          <template #default="{ row }">
            <el-tag disable-transitions :type="STATUS_TAG[row.status]">{{ statusLabel(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="at('使用开关', 'Enabled')" width="100" align="center">
          <template #default="{ row }">
            <el-switch
              v-if="row.boundAt"
              :model-value="row.status === 'bound'"
              inline-prompt
              :active-text="at('开', 'On')"
              :inactive-text="at('关', 'Off')"
              :loading="togglingId === row.id"
              :disabled="!!togglingId || !!removing"
              :aria-label="`${row.name || row.code} 使用开关`"
              @change="(enabled) => toggle(row, enabled ? 'enable' : 'disable')"
            />
            <span v-else class="muted">{{ at('待绑定', 'Pending') }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="at('体型尺码', 'Body Sizing')" width="110" align="center">
          <template #default="{ row }">
            <el-switch
              v-if="row.boundAt"
              :model-value="Boolean(row.sizingEnabled)"
              inline-prompt
              :active-text="at('开', 'On')"
              :inactive-text="at('关', 'Off')"
              :loading="sizingTogglingId === row.id"
              :disabled="!!sizingTogglingId || row.status !== 'bound'"
              :aria-label="`${row.name || row.code} 体型尺码开关`"
              @change="(enabled) => toggleSizing(row, Boolean(enabled))"
            />
            <span v-else class="muted">-</span>
          </template>
        </el-table-column>
        <el-table-column :label="at('默认语言 / 单位', 'Locale / Units')" width="145" align="center">
          <template #default="{ row }">
            <el-tag disable-transitions size="small" effect="plain">
              {{ localeUnitLabel(row) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="at('在线', 'Online')" width="84" align="center">
          <template #default="{ row }">
            <el-tag disable-transitions :type="row.online ? 'success' : 'info'" effect="dark" size="small">{{ row.online ? at('在线', 'Online') : at('离线', 'Offline') }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="lastSeenAt" :label="at('最后在线', 'Last Seen')" width="160" align="center" class-name="num" sortable>
          <template #default="{ row }">{{ fmtTime(row.lastSeenAt) }}</template>
        </el-table-column>
        <el-table-column :label="at('性能', 'Health')" width="140">
          <template #default="{ row }"><el-tag disable-transitions :type="row.performance?.status === 'warning' ? 'warning' : 'info'">
            {{ performanceLabel(row) }}
          </el-tag></template>
        </el-table-column>
        <el-table-column prop="boundAt" :label="at('绑定时间', 'Bound At')" width="160" align="center" class-name="num" sortable>
          <template #default="{ row }">{{ fmtTime(row.boundAt) }}</template>
        </el-table-column>
        <el-table-column :label="at('操作', 'Actions')" width="370" fixed="right">
          <template #default="{ row }">
            <el-button link :icon="Monitor" @click="performanceDevice = row.id">{{ at('性能', 'Health') }}</el-button>
            <el-button v-if="row.boundAt" link :icon="SwitchButton" @click="powerDevice = row">{{ at('电源', 'Power') }}</el-button>
            <el-button v-if="row.status === 'pending'" link type="primary" @click="openBind(row)">{{ at('绑定', 'Bind') }}</el-button>
            <el-button v-if="row.boundAt" link @click="openEdit(row)">{{ at('编辑', 'Edit') }}</el-button>
            <el-button v-if="row.boundAt" link :disabled="resettingId !== null" :loading="resettingId === row.id" @click="resetEpoch(row)">{{ at('重置票据', 'Reset Token') }}</el-button>
            <el-button v-if="row.status === 'disabled'" link type="primary" :loading="togglingId === row.id" :disabled="!!togglingId || !!removing" @click="toggle(row, 'enable')">{{ at('启用', 'Enable') }}</el-button>
            <!-- 破坏性操作统一放最后、红色 -->
            <el-button v-if="row.status !== 'disabled'" link type="danger" :loading="togglingId === row.id" :disabled="!!togglingId || !!removing" @click="toggle(row, 'disable')">{{ at('停用', 'Disable') }}</el-button>
            <el-button v-if="row.status === 'pending'" link type="danger" :loading="removing === row.id" :disabled="!!removing || !!togglingId" @click="remove(row)">{{ at('删除', 'Delete') }}</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div v-loading="loading" class="device-cards" aria-live="polite">
        <el-empty v-if="!filtered.length" :image-size="80" :description="emptyText('暂无设备')" />
        <article v-for="row in filtered" :key="row.id" class="device-card">
          <header class="device-card-head">
            <div>
              <code class="device-code">{{ row.code }}</code>
              <h3>{{ row.name || '未命名设备' }}</h3>
            </div>
            <div class="device-tags">
              <el-switch
                v-if="row.boundAt"
                :model-value="row.status === 'bound'"
                inline-prompt
                active-text="开"
                inactive-text="关"
                size="small"
                :loading="togglingId === row.id"
                :disabled="!!togglingId || !!removing"
                :aria-label="`${row.name || row.code} 使用开关`"
                @change="(enabled) => toggle(row, enabled ? 'enable' : 'disable')"
              />
              <el-tag :type="STATUS_TAG[row.status]" size="small">{{ row.status === 'pending' ? '待绑定' : STATUS_TEXT[row.status] }}</el-tag>
              <el-tag :type="row.online ? 'success' : 'info'" effect="dark" size="small">{{ row.online ? '在线' : '离线' }}</el-tag>
            </div>
          </header>
          <dl class="device-meta">
            <div><dt>所属商户</dt><dd>{{ row.merchantAccount ? `${row.merchantName}（${row.merchantAccount}）` : '全平台展示' }}</dd></div>
            <div><dt>摆放地点</dt><dd>{{ row.location || '未填写' }}</dd></div>
            <div><dt>广告机标识</dt><dd><code>{{ row.shellCode || '-' }}</code></dd></div>
            <div><dt>最后在线</dt><dd>{{ fmtTime(row.lastSeenAt) }}</dd></div>
            <div><dt>出口 IP</dt><dd><code>{{ row.lastSeenIp || '-' }}</code></dd></div>
            <div><dt>性能</dt><dd>{{ performanceLabel(row) }}</dd></div>
            <div v-if="row.boundAt">
              <dt>{{ at('体型尺码', 'Body Sizing') }}</dt>
              <dd>
                <el-switch
                  :model-value="Boolean(row.sizingEnabled)"
                  inline-prompt
                  :active-text="at('开', 'On')"
                  :inactive-text="at('关', 'Off')"
                  size="small"
                  :loading="sizingTogglingId === row.id"
                  :disabled="!!sizingTogglingId || row.status !== 'bound'"
                  :aria-label="`${row.name || row.code} 体型尺码开关`"
                  @change="(enabled) => toggleSizing(row, Boolean(enabled))"
                />
              </dd>
            </div>
            <div><dt>{{ at('默认语言 / 单位', 'Locale / Units') }}</dt><dd>{{ localeUnitLabel(row) }}</dd></div>
          </dl>
          <footer class="device-card-actions">
            <el-button :icon="Monitor" @click="performanceDevice = row.id">{{ at('性能', 'Health') }}</el-button>
            <el-button v-if="row.boundAt" :icon="SwitchButton" @click="powerDevice = row">{{ at('电源', 'Power') }}</el-button>
            <el-button v-if="row.status === 'pending'" type="primary" @click="openBind(row)">{{ at('绑定', 'Bind') }}</el-button>
            <el-button v-if="row.boundAt" @click="openEdit(row)">{{ at('编辑', 'Edit') }}</el-button>
            <el-button v-if="row.boundAt" :disabled="resettingId !== null" :loading="resettingId === row.id" @click="resetEpoch(row)">{{ at('重置票据', 'Reset Token') }}</el-button>
            <el-button v-if="row.status === 'disabled'" type="primary" :loading="togglingId === row.id" :disabled="!!togglingId || !!removing" @click="toggle(row, 'enable')">{{ at('启用', 'Enable') }}</el-button>
            <el-button v-if="row.status !== 'disabled'" type="danger" plain :loading="togglingId === row.id" :disabled="!!togglingId || !!removing" @click="toggle(row, 'disable')">{{ at('停用', 'Disable') }}</el-button>
            <el-button v-if="row.status === 'pending'" type="danger" plain :loading="removing === row.id" :disabled="!!removing || !!togglingId" @click="remove(row)">{{ at('删除', 'Delete') }}</el-button>
          </footer>
        </article>
      </div>
    </template>

    <DevicePowerDialog :model-value="powerDevice !== null" role="admin" :device="powerDevice"
      @update:model-value="v => { if (!v) powerDevice = null; }" @changed="onPowerChanged" />

    <el-dialog :model-value="performanceDevice !== null" :title="at('设备性能', 'Device Health')" width="680px" class="device-performance-dialog" @close="performanceDevice = null">
      <DevicePerformance v-if="viewedPerformance" :value="viewedPerformance.performance" :device-code="viewedPerformance.code" />
    </el-dialog>
    <el-dialog v-model="dialog.open" :title="dialog.mode === 'bind' ? at('绑定设备', 'Bind Device') : at('编辑设备', 'Edit Device')" width="540px"
      :close-on-click-modal="!dialog.saving" :close-on-press-escape="!dialog.saving" :show-close="!dialog.saving">
      <el-form ref="formRef" :model="dialog.form" :rules="rules" label-width="110px" @submit.prevent="submit">
        <el-form-item v-if="dialog.mode === 'bind'" :label="at('设备码', 'Device Code')" prop="code">
          <el-input v-model.trim="dialog.form.code" maxlength="8" :placeholder="at('屏幕上显示的 8 位码', '8-character code on kiosk screen')" style="text-transform: uppercase" />
        </el-form-item>
        <el-form-item :label="at('名称', 'Name')" prop="name">
          <el-input v-model.trim="dialog.form.name" maxlength="40" :placeholder="at('如：万达 1F 中庭 1 号机', 'e.g. SoHo Flagship Kiosk 01')" />
        </el-form-item>
        <el-form-item :label="at('摆放地点', 'Location')" prop="location">
          <el-input v-model.trim="dialog.form.location" maxlength="60" />
        </el-form-item>
        <el-form-item :label="at('所属商户', 'Merchant')" prop="merchantId">
          <el-select v-model="dialog.form.merchantId" filterable :aria-label="at('所属商户', 'Merchant')" style="width: 100%">
            <el-option :value="0" :label="at('全平台展示', 'All Platform')" />
            <el-option v-for="merchant in merchants" :key="merchant.id" :value="merchant.id"
              :label="`${merchant.merchant?.brandName || merchant.brandName || merchant.username} (${merchant.username})`" />
          </el-select>
        </el-form-item>
        <template v-if="dialog.mode === 'edit'">
          <el-form-item :label="at('默认语言', 'Default Locale')" prop="defaultLocale">
            <el-radio-group v-model="dialog.form.defaultLocale" @change="(loc) => { dialog.form.defaultUnit = loc === 'en' ? 'imperial' : 'metric'; }">
              <el-radio-button value="zh">{{ at('中文 (zh)', 'Chinese (zh)') }}</el-radio-button>
              <el-radio-button value="en">{{ at('英文 (en)', 'English (en)') }}</el-radio-button>
            </el-radio-group>
          </el-form-item>
          <el-form-item :label="at('默认单位制', 'Default Units')" prop="defaultUnit">
            <el-radio-group v-model="dialog.form.defaultUnit">
              <el-radio-button value="metric">{{ at('公制 (cm / kg)', 'Metric (cm / kg)') }}</el-radio-button>
              <el-radio-button value="imperial">{{ at('英制 (ft·in / lbs)', 'Imperial (ft·in / lbs)') }}</el-radio-button>
            </el-radio-group>
          </el-form-item>
        </template>
      </el-form>
      <template #footer>
        <el-button :disabled="dialog.saving" @click="dialog.open = false">{{ at('取消', 'Cancel') }}</el-button>
        <el-button type="primary" :loading="dialog.saving" @click="submit">{{ at('确定', 'Save') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { Monitor, Refresh, Search, SwitchButton } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { api } from '../../api.js';
import LoadError from '../../components/LoadError.vue';
import { useListQuery } from '../../composables/useListQuery.js';
import { STATUS_TAG, STATUS_TEXT, fmtTime } from '../../store.js';
import DevicePerformance from '../../components/devices/DevicePerformance.vue';
import DevicePowerDialog from '../../components/devices/DevicePowerDialog.vue';
import { RUNTIME_LABELS } from '../../../../../packages/shared/src/devicePerformance.ts';
import { parseEpochResponse } from './security/types';
import { at } from '../../i18n.ts';

const STATUS_OPTIONS = [
  { value: '', label: '全部', enLabel: 'All' },
  { value: 'pending', label: '待绑定', enLabel: 'Pending' },
  { value: 'bound', label: '已绑定', enLabel: 'Bound' },
  { value: 'disabled', label: '已停用', enLabel: 'Disabled' },
];
const ONLINE_OPTIONS = [
  { value: '', label: '不限', enLabel: 'Any' },
  { value: 'online', label: '在线', enLabel: 'Online' },
  { value: 'offline', label: '离线', enLabel: 'Offline' },
];
const statusLabel = (s) => (s === 'pending'
  ? at('待绑定', 'Pending')
  : s === 'bound' ? at('已绑定', 'Bound') : s === 'disabled' ? at('已停用', 'Disabled') : STATUS_TEXT[s] || s);
const localeUnitLabel = (row) => {
  const loc = row.defaultLocale === 'en' ? 'EN' : at('中文', 'ZH');
  const unit = row.defaultUnit === 'imperial' ? at('英制', 'Imperial') : at('公制', 'Metric');
  return `${loc} · ${unit}`;
};
const items = ref([]);
const autoRefresh = ref(true), performanceDevice = ref(null), powerDevice = ref(null);
// 电源弹窗里改了定时关机，列表同步显示
function onPowerChanged(next) {
  const row = items.value.find(x => x.id === next.deviceId);
  if (row) { row.powerOffAt = next.powerOffAt; row.sleepWindow = next.sleepWindow; }
}
const viewedPerformance = computed(() => items.value.find(row => row.id === performanceDevice.value));
const performanceLabel = row => {
  if (!row.online) return at('离线', 'Offline');
  if (!row.performance) return at('暂无数据', 'No Data');
  const statusKey = row.performance.status;
  const zh = RUNTIME_LABELS[statusKey] || statusKey;
  if (statusKey === 'normal') return at(zh, 'Healthy');
  if (statusKey === 'warning') return at(zh, 'Warning');
  if (statusKey === 'stale') return at(zh, 'Stale');
  return zh;
};
const merchants = ref([]);
// 状态 / 在线筛选：全量数据前端本地过滤；在线标记由服务端按 ONLINE_WINDOW_MS 算好
const status = ref('');
const online = ref('');
const scoped = computed(() =>
  items.value.filter(
    (d) => (!status.value || d.status === status.value) && (!online.value || d.online === (online.value === 'online')),
  ),
);
// 本地搜索；关键字和筛选项同步到 URL
const { keyword, filtered, emptyText: kwEmptyText } = useListQuery(scoped, ['code', 'name', 'location'], {
  status: { ref: status, values: STATUS_OPTIONS.map((o) => o.value) },
  online: { ref: online, values: ONLINE_OPTIONS.map((o) => o.value) },
});
// 有筛选项但没搜索词时，空状态提示不是“暂无设备”
const emptyText = (fallback) =>
  kwEmptyText(items.value.length && (status.value || online.value) ? '没有符合筛选条件的设备' : fallback);
// 工具栏统计按全量设备算，不受筛选影响
const stats = computed(() => ({
  total: items.value.length,
  online: items.value.filter((d) => d.online).length,
  pending: items.value.filter((d) => d.status === 'pending').length,
}));
const loading = ref(false);
// 列表加载失败的原因；非空时表格位置显示 LoadError
const loadError = ref('');
const formRef = ref();
const dialog = reactive({
  open: false,
  mode: 'bind',
  id: null,
  saving: false,
  form: { code: '', name: '', location: '', background: 'white', merchantId: 0, defaultLocale: 'zh', defaultUnit: 'metric' },
});

const rules = {
  code: [{ required: true, pattern: /^[A-Za-z0-9]{8}$/, message: '设备码为 8 位字母或数字', trigger: 'blur' }],
  name: [{ required: true, message: '请填写名称', trigger: 'blur' }],
};

let loadSeq = 0;
let pollTimer = null;
let unmounted = false;
let hasLoaded = false;

async function loadMerchants() {
  try {
    merchants.value = (await api('admin/merchants')).items;
  } catch {
    // 商户列表辅助绑定下拉，不影响设备列表展示
  }
}

async function load({ silent = false } = {}) {
  const seq = ++loadSeq;
  if (!silent) loading.value = true;
  try {
    const devices = await api('admin/devices');
    if (unmounted || seq !== loadSeq) return;
    items.value = devices.items;
    hasLoaded = true;
    loadError.value = '';
  } catch (e) {
    if (unmounted || seq !== loadSeq) return;
    if (!silent || !hasLoaded) loadError.value = e.message || '加载失败';
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

async function refreshAll() {
  await Promise.all([load(), loadMerchants()]);
}

function openBind(row) {
  if (dialog.saving) return;
  Object.assign(dialog, {
    open: true,
    mode: 'bind',
    id: null,
    form: {
      code: row?.code ?? '',
      name: '',
      location: '',
      background: 'white',
      merchantId: 0,
      defaultLocale: 'zh',
      defaultUnit: 'metric',
    },
  });
  if (!merchants.value.length) void loadMerchants();
  nextTick(() => formRef.value?.clearValidate());
}

function openEdit(row) {
  if (dialog.saving) return;
  Object.assign(dialog, {
    open: true,
    mode: 'edit',
    id: row.id,
    form: {
      code: row.code,
      name: row.name,
      location: row.location,
      background: row.background || 'white',
      merchantId: row.merchantId ?? 0,
      defaultLocale: row.defaultLocale === 'en' ? 'en' : 'zh',
      defaultUnit: row.defaultUnit === 'imperial' ? 'imperial' : 'metric',
    },
  });
  if (!merchants.value.length) void loadMerchants();
  nextTick(() => formRef.value?.clearValidate());
}

async function submit() {
  if (dialog.saving) return;
  dialog.saving = true;
  let saved = false;
  try {
    if (!(await formRef.value.validate().catch(() => false))) return;
    const { code, name, location, background, defaultLocale, defaultUnit } = dialog.form;
    const merchantId = dialog.form.merchantId || null;
    if (dialog.mode === 'bind') {
      await api('admin/devices/bind', { method: 'POST', body: { code: code.toUpperCase(), name, location, merchantId } });
    } else {
      await api(`admin/devices/${dialog.id}`, {
        method: 'PATCH',
        body: { name, location, background, merchantId, defaultLocale, defaultUnit },
      });
    }
    saved = true;
    ElMessage.success('已保存');
    dialog.open = false;
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    dialog.saving = false;
  }
  if (saved) await load();
}

const togglingId = ref(null);
const sizingTogglingId = ref(null);
async function toggleSizing(row, enabled) {
  if (sizingTogglingId.value) return;
  sizingTogglingId.value = row.id;
  try {
    await api(`admin/devices/${row.id}`, { method: 'PATCH', body: { sizingEnabled: enabled } });
    ElMessage.success(enabled ? '已开启体型尺码入口，设备 10 秒内生效' : '已关闭体型尺码入口');
    await load({ silent: true });
  } catch (e) {
    ElMessage.error(e.message || '切换失败');
  } finally {
    sizingTogglingId.value = null;
  }
}
async function toggle(row, action) {
  if (togglingId.value || removing.value) return;
  togglingId.value = row.id;
  try {
    if (action === 'disable') {
      const label = row.name ? `${row.name}（${row.code}）` : row.code;
      const ok = await ElMessageBox.confirm(`关闭「${label}」后，该设备 10 秒内将退出当前界面并锁定，无法继续使用系统。`, '关闭设备使用权限', {
        type: 'warning',
        confirmButtonText: '确认关闭',
      }).catch(() => false);
      if (!ok) return;
    }
    await api(`admin/devices/${row.id}/${action}`, { method: 'POST' });
    ElMessage.success(action === 'disable' ? '已关闭，设备 10 秒内自动锁定' : '已开启，设备即将恢复可用');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    togglingId.value = null;
  }
}

// 删除中的设备 id（防连点），null 表示空闲
const removing = ref(null);
const resettingId = ref(null);
async function resetEpoch(row) {
  if (resettingId.value !== null) return;
  resettingId.value = row.id;
  try {
    const ok = await ElMessageBox.confirm(`重置 ${row.name || row.code} 的票据后，当前生成连接可能中断，设备重新连接后恢复。`, '重置设备票据', {
      type: 'warning', confirmButtonText: '确认重置', cancelButtonText: '取消',
    }).catch(() => false);
    if (!ok) return;
    parseEpochResponse(await api(`admin/security/devices/${row.id}/rt-epoch`, { method: 'POST' }));
    ElMessage.success('票据已重置');
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    resettingId.value = null;
  }
}

// 清理待绑定设备（DVC-01）：服务端只允许删 pending
async function remove(row) {
  if (removing.value || togglingId.value) return;
  removing.value = row.id;
  try {
    const ok = await ElMessageBox.confirm(`确定删除待绑定设备 ${row.code}？设备重新开机会再次注册。`, '删除设备', {
      type: 'warning',
      confirmButtonText: '删除',
    }).catch(() => false);
    if (!ok) return;
    await api(`admin/devices/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    removing.value = null;
  }
}

function clearPollTimer() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function schedulePoll() {
  clearPollTimer();
  if (unmounted || !autoRefresh.value) return;
  pollTimer = setTimeout(async () => {
    pollTimer = null;
    if (unmounted || !autoRefresh.value) return;
    if (!document.hidden && !loading.value) await load({ silent: true });
    schedulePoll();
  }, 10_000);
}

watch(autoRefresh, (enabled) => {
  if (enabled) schedulePoll();
  else clearPollTimer();
});

onMounted(async () => {
  await refreshAll();
  schedulePoll();
});
onUnmounted(() => {
  unmounted = true;
  clearPollTimer();
});
</script>

<style scoped>
:global(.device-performance-dialog){max-width:calc(100vw - 24px)}
:global(.device-performance-dialog .el-dialog__body){max-height:70svh;overflow-y:auto}
.filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
.head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
/* 间距统一交给 gap，去掉 Element Plus 相邻按钮的默认左外边距 */
.head-actions .el-button + .el-button {
  margin-left: 0;
}
/* 数字、时间列等宽数字，便于纵向比对 */
:deep(.num) {
  font-variant-numeric: tabular-nums;
}
.search {
  width: 240px;
}
.device-cards {
  display: none;
}
@media (max-width: 768px) {
  .head-actions,
  .search {
    width: 100%;
  }
  .devices-table {
    display: none;
  }
  .device-cards {
    display: grid;
    gap: 12px;
  }
  .device-card {
    min-width: 0;
    padding: 16px;
    border: 1px solid var(--glass-edge);
    border-radius: 12px;
    background: var(--glass-bg-strong);
    box-shadow: var(--glass-shadow);
    -webkit-backdrop-filter: var(--glass-blur);
    backdrop-filter: var(--glass-blur);
  }
  .device-card-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .device-card-head h3 {
    margin: 6px 0 0;
    font-size: 16px;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }
  .device-code {
    font-size: 13px;
    color: var(--el-text-color-secondary);
  }
  .device-tags {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 6px;
    flex-shrink: 0;
  }
  .device-meta {
    display: grid;
    gap: 10px;
    margin: 16px 0;
    padding: 14px 0;
    border-top: 1px solid var(--glass-hairline);
    border-bottom: 1px solid var(--glass-hairline);
  }
  .device-meta > div {
    display: grid;
    grid-template-columns: 84px minmax(0, 1fr);
    gap: 12px;
    align-items: start;
  }
  .device-meta dt {
    color: var(--el-text-color-secondary);
    font-size: 12px;
    line-height: 1.5;
  }
  .device-meta dd {
    min-width: 0;
    margin: 0;
    color: var(--el-text-color-regular);
    font-size: 14px;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .device-card-actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .device-card-actions .el-button {
    width: 100%;
    min-height: 44px;
    margin-left: 0;
  }
  .device-card-actions .el-button:last-child:nth-child(odd) {
    grid-column: 1 / -1;
  }
}
@media (min-width: 600px) and (max-width: 768px) {
  .device-cards {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-items: start;
  }
}
</style>
