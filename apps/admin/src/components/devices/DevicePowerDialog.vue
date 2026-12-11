<template>
  <el-dialog :model-value="modelValue" :title="`设备电源 · ${device?.name || device?.code || ''}`" width="520px"
    class="device-power-dialog" @close="close">
    <div v-loading="loading">
      <LoadError v-if="loadError" :message="loadError" @retry="refresh" />
      <template v-else-if="state">
        <p class="line">
          <el-tag :type="state.online ? 'success' : 'info'" size="small">{{ state.online ? '在线' : '离线' }}</el-tag>
          <span class="muted">最后在线：{{ state.lastSeenAt ? fmtTime(state.lastSeenAt) : '从未上线' }}</span>
        </p>

        <section class="block">
          <h4>远程操作</h4>
          <p class="muted">立即执行，正在进行的试穿会中断。指令 2 分钟内有效，设备不在线就作废。</p>
          <div class="actions">
            <el-button :loading="sending === 'restart'" :disabled="!!sending" @click="send('restart')">重启设备</el-button>
            <el-button type="danger" :loading="sending === 'shutdown'" :disabled="!!sending" @click="send('shutdown')">关闭设备</el-button>
          </div>
          <el-alert v-if="described" :title="described.text" :type="described.type" :closable="false" show-icon class="status">
            <template #default>
              <span class="muted">{{ fmtTime(state.command!.createdAt) }}</span>
            </template>
          </el-alert>
        </section>

        <section class="block">
          <h4>每天定时关机</h4>
          <p class="muted">按北京时间。到点时有人在试穿会等结束再关，最多等 30 分钟；过了时间才开机的设备当天不会再关。关机后需要按电源键开机。</p>
          <div class="schedule">
            <el-switch v-model="scheduleOn" active-text="开启" inactive-text="关闭" />
            <el-time-picker v-model="scheduleTime" :disabled="!scheduleOn" format="HH:mm" value-format="HH:mm"
              placeholder="选择时间" :clearable="false" style="width: 130px" />
            <el-button type="primary" :loading="saving" :disabled="!scheduleDirty || (scheduleOn && !scheduleTime)" @click="saveSchedule">保存</el-button>
          </div>
          <p class="muted current">当前：{{ state.powerOffAt ? `每天 ${state.powerOffAt} 关机` : '未开启' }}</p>
        </section>

        <section class="block">
          <h4>每日休眠</h4>
          <p class="muted">休眠只黑屏，不关机；Windows 如需夜间关机请另设定时关机，并在主机 BIOS 设置定时开机。
按北京时间，可跨午夜（如 21:00 至 08:00）。休眠时停广告和声音、关闭摄像头，不能试穿；有人在试穿时等用完回到待机页再黑屏，到结束时间自动恢复。</p>
          <div class="schedule">
            <el-switch v-model="sleepOn" active-text="开启" inactive-text="关闭" aria-label="每日休眠" />
            <el-time-picker v-model="sleepFrom" :disabled="!sleepOn" format="HH:mm" value-format="HH:mm"
              placeholder="开始" :clearable="false" style="width: 110px" aria-label="休眠开始时间" />
            <span class="muted inline">至</span>
            <el-time-picker v-model="sleepTo" :disabled="!sleepOn" format="HH:mm" value-format="HH:mm"
              placeholder="结束" :clearable="false" style="width: 110px" aria-label="休眠结束时间" />
            <el-button type="primary" :loading="savingSleep" :disabled="!sleepDirty || sleepInvalid" @click="saveSleep">保存</el-button>
          </div>
          <p v-if="sleepInvalid" class="muted current error">开始和结束时间不能相同</p>
          <p v-else class="muted current">当前：{{ state.sleepWindow ? `每天 ${state.sleepWindow.from} 至 ${state.sleepWindow.to} 休眠` : '未开启' }}</p>
        </section>
      </template>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { ElMessage, ElMessageBox } from 'element-plus';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import LoadError from '../LoadError.vue';
import { fmtTime } from '../../store.js';
import {
  describeCommand, getPowerState, savePowerSchedule, saveSleepWindow, sendPowerCommand,
  type PowerAction, type PowerRole, type PowerState,
} from '../../api/devicePower';

const props = defineProps<{
  modelValue: boolean;
  role: PowerRole;
  device: { id: number; name?: string; code?: string } | null;
}>();
const emit = defineEmits<{ 'update:modelValue': [boolean]; changed: [PowerState] }>();

const POLL_MS = 3000;
const state = ref<PowerState | null>(null);
const loading = ref(false), loadError = ref(''), saving = ref(false);
const sending = ref<PowerAction | ''>('');
const scheduleOn = ref(false), scheduleTime = ref<string>('22:00');
const sleepOn = ref(false), sleepFrom = ref<string>('21:00'), sleepTo = ref<string>('08:00'), savingSleep = ref(false);
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let epoch = 0;

const described = computed(() => describeCommand(state.value?.command ?? null));
const scheduleDirty = computed(() => {
  const saved = state.value?.powerOffAt ?? null;
  const next = scheduleOn.value ? scheduleTime.value || null : null;
  return saved !== next;
});

const sleepInvalid = computed(() => sleepOn.value && (!sleepFrom.value || !sleepTo.value || sleepFrom.value === sleepTo.value));
const sleepDirty = computed(() => {
  const saved = state.value?.sleepWindow ?? null;
  if (!sleepOn.value) return saved !== null;
  return saved?.from !== sleepFrom.value || saved?.to !== sleepTo.value;
});

function stopPoll() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
}

function apply(next: PowerState, syncSchedule = false) {
  state.value = next;
  if (syncSchedule) {
    scheduleOn.value = Boolean(next.powerOffAt);
    if (next.powerOffAt) scheduleTime.value = next.powerOffAt;
    sleepOn.value = Boolean(next.sleepWindow);
    if (next.sleepWindow) { sleepFrom.value = next.sleepWindow.from; sleepTo.value = next.sleepWindow.to; }
  }
  emit('changed', next);
  stopPoll();
  if (describeCommand(next.command)?.inFlight && props.modelValue) pollTimer = setTimeout(poll, POLL_MS);
}

async function poll() {
  if (!props.device || !props.modelValue) return;
  const mine = epoch;
  try {
    const next = await getPowerState(props.role, props.device.id);
    if (mine === epoch) apply(next);
  } catch {
    if (mine === epoch && props.modelValue) pollTimer = setTimeout(poll, POLL_MS);
  }
}

async function refresh() {
  if (!props.device) return;
  const mine = ++epoch;
  loading.value = true;
  loadError.value = '';
  try {
    const next = await getPowerState(props.role, props.device.id);
    if (mine === epoch) apply(next, true);
  } catch (error) {
    if (mine === epoch) loadError.value = error instanceof Error ? error.message : '加载失败';
  } finally {
    if (mine === epoch) loading.value = false;
  }
}

async function send(action: PowerAction) {
  if (!props.device || !state.value) return;
  const verb = action === 'shutdown' ? '关机' : '重启';
  const lines = [
    action === 'shutdown' ? '关机后需要到现场按电源键才能开机。' : '设备会重启，大约 1~2 分钟后恢复。',
    '正在进行的试穿会立即中断。',
    state.value.online ? '' : '设备当前离线：2 分钟内没上线，指令会自动作废。',
  ].filter(Boolean);
  try {
    await ElMessageBox.confirm(lines.join('\n'), `确认${verb}「${props.device.name || props.device.code}」？`, {
      type: 'warning', confirmButtonText: `确认${verb}`, cancelButtonText: '取消',
      confirmButtonClass: action === 'shutdown' ? 'el-button--danger' : '',
    });
  } catch {
    return;
  }
  sending.value = action;
  const mine = ++epoch;
  try {
    const next = await sendPowerCommand(props.role, props.device.id, action);
    if (mine === epoch) apply(next);
    ElMessage.success(`${verb}指令已发送`);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : `${verb}失败`);
  } finally {
    sending.value = '';
  }
}

async function saveSchedule() {
  if (!props.device) return;
  saving.value = true;
  const mine = ++epoch;
  try {
    const next = await savePowerSchedule(props.role, props.device.id, scheduleOn.value ? scheduleTime.value : null);
    if (mine === epoch) apply(next, true);
    ElMessage.success(next.powerOffAt ? `已设置每天 ${next.powerOffAt} 关机` : '已关闭定时关机');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  } finally {
    saving.value = false;
  }
}

async function saveSleep() {
  if (!props.device || sleepInvalid.value) return;
  savingSleep.value = true;
  const mine = ++epoch;
  try {
    const next = await saveSleepWindow(props.role, props.device.id, sleepOn.value ? { from: sleepFrom.value, to: sleepTo.value } : null);
    if (mine === epoch) apply(next, true);
    ElMessage.success(next.sleepWindow ? `已设置每天 ${next.sleepWindow.from} 至 ${next.sleepWindow.to} 休眠` : '已关闭每日休眠');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  } finally {
    savingSleep.value = false;
  }
}

function close() {
  emit('update:modelValue', false);
}

watch(() => [props.modelValue, props.device?.id] as const, ([open]) => {
  stopPoll();
  epoch++;
  if (open) void refresh();
  else state.value = null;
}, { immediate: true });

onBeforeUnmount(stopPoll);
</script>

<style scoped>
.line { display: flex; align-items: center; gap: 8px; margin: 0 0 12px; }
.block { margin-top: 16px; }
.block h4 { margin: 0 0 6px; font-size: 14px; }
.muted { color: var(--el-text-color-secondary); font-size: 12px; margin: 0 0 8px; white-space: pre-line; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; }
.status { margin-top: 10px; }
.schedule { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.current { margin-top: 8px; }
.current.error { color: var(--el-color-danger); }
.inline { margin: 0; }
</style>
