<template>
  <el-dialog :model-value="modelValue" :title="at(`电源与待机 · ${device?.name || device?.code || ''}`, `Power & standby · ${device?.name || device?.code || ''}`)" width="540px"
    class="device-power-dialog" @close="close">
    <div v-loading="loading">
      <LoadError v-if="loadError" :message="loadError" @retry="refresh" />
      <template v-else-if="state">
        <p class="line">
          <el-tag :type="state.online ? 'success' : 'info'" size="small">{{ state.online ? at('在线', 'Online') : at('离线', 'Offline') }}</el-tag>
          <span class="muted">{{ at('最后在线：', 'Last seen:') }}{{ state.lastSeenAt ? fmtTime(state.lastSeenAt) : at('从未上线', 'Never online') }}</span>
        </p>

        <section class="block">
          <h4>{{ at('远程操作', 'Remote actions') }}</h4>
          <p class="muted">{{ at('立即执行，正在进行的试穿会中断。指令 2 分钟内有效，设备不在线就作废。', 'The command interrupts any active try-on and expires if the device stays offline for 2 minutes.') }}</p>
          <div class="actions">
            <el-button :loading="sending === 'restart'" :disabled="!!sending" @click="send('restart')">{{ at('重启设备', 'Restart device') }}</el-button>
            <el-button type="danger" :loading="sending === 'shutdown'" :disabled="!!sending" @click="send('shutdown')">{{ at('关闭设备', 'Shut down device') }}</el-button>
          </div>
          <el-alert v-if="described" :title="described.text" :type="described.type" :closable="false" show-icon class="status">
            <template #default>
              <span class="muted">{{ fmtTime(state.command!.createdAt) }}</span>
            </template>
          </el-alert>
        </section>

        <section class="block">
          <h4>{{ at('每天定时关机', 'Daily shutdown') }}</h4>
          <p class="muted">{{ at('按北京时间。到点时有人在试穿会等结束再关，最多等 30 分钟；过了时间才开机的设备当天不会再关。关机后需要按电源键开机。', 'Uses Beijing time. An active try-on can delay shutdown by up to 30 minutes. Devices powered on after the scheduled time skip shutdown that day. Press the power button to turn the device back on.') }}</p>
          <div class="schedule">
            <el-switch v-model="scheduleOn" :active-text="at('开启', 'Enable')" :inactive-text="at('关闭', 'Disable')" />
            <el-time-picker v-model="scheduleTime" :disabled="!scheduleOn" format="HH:mm" value-format="HH:mm"
              :placeholder="at('选择时间', 'Select time')" :clearable="false" style="width: 130px" />
            <el-button type="primary" :loading="saving" :disabled="!scheduleDirty || (scheduleOn && !scheduleTime)" @click="saveSchedule">{{ at('保存', 'Save') }}</el-button>
          </div>
          <p class="muted current">{{ at('当前：', 'Current:') }}{{ state.powerOffAt ? at(`每天 ${state.powerOffAt} 关机`, `Shuts down daily at ${state.powerOffAt}`) : at('未开启', 'Disabled') }}</p>
        </section>

        <section class="block">
          <h4>{{ at('每日休眠', 'Daily sleep') }}</h4>
          <p class="muted">{{ at('休眠只黑屏，不关机；Windows 如需夜间关机请另设定时关机，并在主机 BIOS 设置定时开机。\n按北京时间，可跨午夜（如 21:00 至 08:00）。休眠时停广告和声音、关闭摄像头，不能试穿；有人在试穿时等用完回到待机页再黑屏，到结束时间自动恢复。', 'Sleep blanks the screen and keeps the device on. For overnight Windows shutdown, set a separate shutdown schedule and enable scheduled startup in the computer BIOS.\nUses Beijing time and can span midnight (e.g. 21:00 to 08:00). Sleep pauses ads and sound, turns off the camera, and disables try-on. Active try-ons finish before sleep starts. The device wakes at the scheduled end time.') }}</p>
          <div class="schedule">
            <el-switch v-model="sleepOn" :active-text="at('开启', 'Enable')" :inactive-text="at('关闭', 'Disable')" :aria-label="at('每日休眠', 'Daily sleep')" />
            <el-time-picker v-model="sleepFrom" :disabled="!sleepOn" format="HH:mm" value-format="HH:mm"
              :placeholder="at('开始', 'Start')" :clearable="false" style="width: 110px" :aria-label="at('休眠开始时间', 'Sleep start time')" />
            <span class="muted inline">{{ at('至', 'to') }}</span>
            <el-time-picker v-model="sleepTo" :disabled="!sleepOn" format="HH:mm" value-format="HH:mm"
              :placeholder="at('结束', 'End')" :clearable="false" style="width: 110px" :aria-label="at('休眠结束时间', 'Sleep end time')" />
            <el-button type="primary" :loading="savingSleep" :disabled="!sleepDirty || sleepInvalid" @click="saveSleep">{{ at('保存', 'Save') }}</el-button>
          </div>
          <p v-if="sleepInvalid" class="muted current error">{{ at('开始和结束时间不能相同', 'Start and end times must differ') }}</p>
          <p v-else class="muted current">{{ at('当前：', 'Current:') }}{{ state.sleepWindow ? at(`每天 ${state.sleepWindow.from} 至 ${state.sleepWindow.to} 休眠`, `Sleeps daily from ${state.sleepWindow.from} to ${state.sleepWindow.to}`) : at('未开启', 'Disabled') }}</p>
        </section>

        <section class="block">
          <h4>{{ at('待机视频', 'Standby video') }}</h4>
          <p class="muted">{{ at('没人操作多久后自动轮播广告视频，以及播放音量。保存后设备在线时约 1 分钟内生效。\n之后有人在设备上改了，就以现场为准，直到这里再保存一次。', 'Set how long the device waits before playing ads and how loud they play. Changes reach online devices in about a minute.\nSettings changed on the device take precedence until you save here again.') }}</p>
          <div class="schedule">
            <el-switch v-model="idleOn" :active-text="at('自动播放', 'Autoplay')" :inactive-text="at('不播放', 'Do not play')" :aria-label="at('待机视频自动播放', 'Standby video autoplay')" />
            <el-input-number v-model="idleSeconds" :min="1" :max="3600" :precision="0" :disabled="!idleOn" controls-position="right"
              style="width: 120px" :aria-label="at('没人操作多少秒后播放', 'Seconds of inactivity before playback')" />
            <span class="muted inline">{{ at('秒后播放', 'seconds before playback') }}</span>
          </div>
          <div class="schedule volume">
            <span class="muted inline">{{ at('音量', 'Volume') }}</span>
            <el-slider v-model="idleVolume" :min="0" :max="100" style="width: 220px" :aria-label="at('待机视频音量', 'Standby video volume')" />
            <span class="muted inline num">{{ idleVolume }}</span>
            <el-button type="primary" :loading="savingIdle" :disabled="!idleDirty" @click="saveIdle">{{ at('保存', 'Save') }}</el-button>
          </div>
          <p class="muted current">{{ at('后台设置：', 'Admin setting:') }}{{ idleText(state.idleAd?.setting ?? null) }}</p>
          <p class="muted current">{{ at('设备当前：', 'Current device setting:') }}{{ state.idleAd?.reported
            ? at(`${idleText(state.idleAd.reported)}（${fmtTime(state.idleAd.reported.at)} 上报）`, `${idleText(state.idleAd.reported)} (reported ${fmtTime(state.idleAd.reported.at)})`)
            : at('还没上报（设备更新到新版本后才有）', 'No report yet. The device needs a software update to report its settings.') }}</p>
        </section>
      </template>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { at } from '../../i18n';
import { ElMessage, ElMessageBox } from 'element-plus';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import LoadError from '../LoadError.vue';
import { fmtTime } from '../../store.js';
import {
  describeCommand, getPowerState, saveIdleAd, savePowerSchedule, saveSleepWindow, sendPowerCommand,
  type IdleAd, type PowerAction, type PowerRole, type PowerState,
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
const idleOn = ref(true), idleSeconds = ref(30), idleVolume = ref(0), savingIdle = ref(false);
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

// 后台没设过时保存按钮也可点，用于第一次下发
const idleDirty = computed(() => {
  const s = state.value?.idleAd?.setting;
  return !s || s.enabled !== idleOn.value || s.seconds !== idleSeconds.value || s.volume !== idleVolume.value;
});
const idleText = (v: IdleAd | null) => (v
  ? (v.enabled ? at(`没人操作 ${v.seconds} 秒后播放，音量 ${v.volume}`, `Plays after ${v.seconds}s of inactivity at volume ${v.volume}`) : at(`不播放（音量 ${v.volume}）`, `Autoplay off (volume ${v.volume})`))
  : at('没设过，用设备本机的设置', 'Uses the settings on the device'));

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
    // 后台没设过就先填设备当前的值
    const idle = next.idleAd?.setting ?? next.idleAd?.reported ?? null;
    idleOn.value = idle?.enabled ?? true;
    idleSeconds.value = idle?.seconds ?? 30;
    idleVolume.value = idle?.volume ?? 0;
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
    if (mine === epoch) loadError.value = error instanceof Error ? error.message : at('加载失败', 'Failed to load');
  } finally {
    if (mine === epoch) loading.value = false;
  }
}

async function send(action: PowerAction) {
  if (!props.device || !state.value) return;
  const verb = action === 'shutdown' ? at('关机', 'Shut down') : at('重启', 'Restart');
  const lines = [
    action === 'shutdown' ? at('关机后需要到现场按电源键才能开机。', 'Someone must press the power button on site to turn the device back on.') : at('设备会重启，大约 1~2 分钟后恢复。', 'The device will restart and return in about 1–2 minutes.'),
    at('正在进行的试穿会立即中断。', 'Any active try-on will end immediately.'),
    state.value.online ? '' : at('设备当前离线：2 分钟内没上线，指令会自动作废。', 'The device is offline. The command expires if it stays offline for 2 minutes.'),
  ].filter(Boolean);
  try {
    await ElMessageBox.confirm(lines.join('\n'), at(`确认${verb}「${props.device.name || props.device.code}」？`, `${verb} “${props.device.name || props.device.code}”?`), {
      type: 'warning', confirmButtonText: at(`确认${verb}`, `Confirm: ${verb}`), cancelButtonText: at('取消', 'Cancel'),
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
    ElMessage.success(at(`${verb}指令已发送`, `Command sent: ${verb}`));
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : at(`${verb}失败`, `Command failed: ${verb}`));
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
    ElMessage.success(next.powerOffAt ? at(`已设置每天 ${next.powerOffAt} 关机`, `Daily shutdown set for ${next.powerOffAt}`) : at('已关闭定时关机', 'Scheduled shutdown disabled'));
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : at('保存失败', 'Failed to save'));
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
    ElMessage.success(next.sleepWindow ? at(`已设置每天 ${next.sleepWindow.from} 至 ${next.sleepWindow.to} 休眠`, `Daily sleep set from ${next.sleepWindow.from} to ${next.sleepWindow.to}`) : at('已关闭每日休眠', 'Daily sleep disabled'));
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : at('保存失败', 'Failed to save'));
  } finally {
    savingSleep.value = false;
  }
}

async function saveIdle() {
  if (!props.device) return;
  savingIdle.value = true;
  const mine = ++epoch;
  try {
    const body = { enabled: idleOn.value, seconds: idleSeconds.value, volume: idleVolume.value };
    const next = await saveIdleAd(props.role, props.device.id, body);
    if (mine === epoch) apply(next, true);
    ElMessage.success(body.enabled ? at(`已设置：没人操作 ${body.seconds} 秒后播放，音量 ${body.volume}`, `Saved: play after ${body.seconds}s of inactivity at volume ${body.volume}`) : at('已设置：不自动播放待机视频', 'Saved: standby autoplay off'));
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : at('保存失败', 'Failed to save'));
  } finally {
    savingIdle.value = false;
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
.volume { margin-top: 10px; }
.num { font-variant-numeric: tabular-nums; min-width: 24px; }
</style>
