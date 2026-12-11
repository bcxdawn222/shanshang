import { request } from './api.js';
import { applySleepWindow, parseSleepWindow } from './afterHours.ts';

/**
 * 远程关机 / 重启与每日定时关机（设备端）。
 * - 远程指令随心跳下发：校验有效期 → 客户端不支持则回报 UNSUPPORTED → 先回报 executing，服务端确认后才执行。
 *   服务端返回过期 / 已作废时不执行；同一指令只处理一次。
 * - 定时关机：按服务器时间换算北京时间，只在运行中跨过设定时刻才触发；开机时已过点则顺延到次日。
 *   到点正在试穿 / 角色体验时等结束，最多等 30 分钟；休眠醒来已错过 5 分钟以上则跳过当天。
 */

type PowerAction = 'shutdown' | 'restart';
interface PowerCommand { id: string; action: PowerAction; expiresAt: number }
interface HeartbeatPower { serverTime?: unknown; powerOffAt?: unknown; powerCommand?: unknown; sleepWindow?: unknown }

const METHOD = { shutdown: 'shutdownWindowsComputer', restart: 'restartWindowsComputer' } as const;
const CHECK_MS = 20_000;
const MAX_WAIT_MS = 30 * 60_000;
const MISSED_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
const CST_OFFSET_MS = 8 * 3_600_000;
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const ID_RE = /^pc_[A-Za-z0-9_-]{22}$/;

let isBusy: () => boolean = () => false;
let serverOffset = 0;
let schedule: string | null = null;
let target: number | null = null;
let dueSince: number | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let executing = false;
const handled = new Set<string>();

const serverNow = () => Date.now() + serverOffset;

/** 严格晚于 after 的下一个北京时间 HH:MM（毫秒时间戳） */
export function nextPowerOff(hhmm: string, after: number): number | null {
  const match = HHMM_RE.exec(hhmm);
  if (!match) return null;
  const dayStart = Math.floor((after + CST_OFFSET_MS) / DAY_MS) * DAY_MS - CST_OFFSET_MS;
  let at = dayStart + (Number(match[1]) * 60 + Number(match[2])) * 60_000;
  if (at <= after) at += DAY_MS;
  return at;
}

function bridgeMethod(action: PowerAction): (() => Promise<unknown>) | null {
  const bridge = window.MagicMirrorKiosk;
  const fn = bridge?.[METHOD[action]];
  return typeof fn === 'function' ? () => fn.call(bridge) : null;
}

function confirmed(action: PowerAction, result: unknown): boolean {
  if (typeof result !== 'object' || result === null) return false;
  const key = action === 'restart' ? 'restart' : 'shutdown';
  return (result as Record<string, unknown>)[key] === true;
}

async function post(path: string, body: Record<string, string>): Promise<number> {
  const { status } = await request(path, { method: 'POST', body, timeoutMs: 5000 });
  return status;
}

function parseCommand(value: unknown): PowerCommand | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== 'string' || !ID_RE.test(v.id)) return null;
  if (v.action !== 'shutdown' && v.action !== 'restart') return null;
  if (typeof v.expiresAt !== 'number' || !Number.isFinite(v.expiresAt)) return null;
  return { id: v.id, action: v.action, expiresAt: v.expiresAt };
}

async function runCommand(cmd: PowerCommand): Promise<void> {
  if (handled.has(cmd.id) || executing) return;
  handled.add(cmd.id);
  if (serverNow() > cmd.expiresAt) return;
  const execute = bridgeMethod(cmd.action);
  try {
    if (!execute) {
      await post('device/power/ack', { id: cmd.id, status: 'failed', reason: 'UNSUPPORTED' });
      return;
    }
    // 服务端确认（未过期、未被新指令作废）后才执行
    if (await post('device/power/ack', { id: cmd.id, status: 'executing' }) !== 200) return;
  } catch (error) {
    handled.delete(cmd.id); // 网络失败：下次心跳重试
    console.warn('[power] 回报失败', error instanceof Error ? error.message : error);
    return;
  }
  executing = true;
  try {
    if (!confirmed(cmd.action, await execute())) throw new Error('客户端未确认');
  } catch (error) {
    executing = false;
    console.warn('[power] 执行失败', error instanceof Error ? error.message : error);
    await post('device/power/ack', { id: cmd.id, status: 'failed', reason: 'EXEC_FAILED' }).catch(() => {});
  }
}

async function runScheduled(): Promise<void> {
  const execute = bridgeMethod('shutdown');
  if (!execute) {
    await post('device/power/report', { action: 'shutdown', status: 'failed', reason: 'UNSUPPORTED' }).catch(() => {});
    return;
  }
  // 记录尽力而为：网络不通也照常关机
  await post('device/power/report', { action: 'shutdown', status: 'executing' }).catch(() => {});
  executing = true;
  try {
    if (!confirmed('shutdown', await execute())) throw new Error('客户端未确认');
  } catch (error) {
    executing = false;
    console.warn('[power] 定时关机失败', error instanceof Error ? error.message : error);
    await post('device/power/report', { action: 'shutdown', status: 'failed', reason: 'EXEC_FAILED' }).catch(() => {});
  }
}

function checkSchedule(): void {
  if (!schedule || target === null || executing) return;
  const t = serverNow();
  if (t < target) return;
  if (dueSince === null) {
    if (t - target > MISSED_MS) { // 休眠 / 卡顿错过了，顺延到下一天
      target = nextPowerOff(schedule, t);
      return;
    }
    dueSince = t;
  }
  if (isBusy() && t - dueSince < MAX_WAIT_MS) return;
  target = nextPowerOff(schedule, t);
  dueSince = null;
  void runScheduled();
}

export function initPowerControl(options: { busy: () => boolean }): void {
  isBusy = options.busy;
  if (!timer) timer = setInterval(checkSchedule, CHECK_MS);
}

/** 每次心跳成功（200）后调用 */
export function acceptHeartbeatPower(data: HeartbeatPower | null | undefined): void {
  if (!data) return;
  if (typeof data.serverTime === 'number' && Number.isFinite(data.serverTime)) serverOffset = data.serverTime - Date.now();
  // 每日休眠与定时关机共用服务器时差，互不影响
  applySleepWindow(parseSleepWindow(data.sleepWindow), serverOffset);
  const next = typeof data.powerOffAt === 'string' && HHMM_RE.test(data.powerOffAt) ? data.powerOffAt : null;
  if (next !== schedule) {
    schedule = next;
    target = next ? nextPowerOff(next, serverNow()) : null;
    dueSince = null;
  }
  const cmd = parseCommand(data.powerCommand);
  if (cmd) void runCommand(cmd);
}
