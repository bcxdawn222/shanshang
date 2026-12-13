import { api } from '../api.js';

export type PowerRole = 'admin' | 'merchant';
export type PowerAction = 'shutdown' | 'restart';
export type PowerStatus = 'pending' | 'executing' | 'failed' | 'cancelled' | 'expired';

export interface PowerCommand {
  id: string;
  action: PowerAction;
  source: 'admin' | 'merchant' | 'schedule';
  status: PowerStatus;
  reason: 'UNSUPPORTED' | 'EXEC_FAILED' | null;
  createdAt: number;
  expiresAt: number;
  deliveredAt: number | null;
  ackedAt: number | null;
}

export interface PowerState {
  deviceId: number;
  online: boolean;
  lastSeenAt: number | null;
  powerOffAt: string | null;
  /** 每日休眠（北京时间，可跨午夜）；null 为未开启 */
  sleepWindow: SleepWindow | null;
  command: PowerCommand | null;
  /** 待机视频：后台设置（null 为没设过，设备用本机设置）和设备上报的当前实际值 */
  idleAd: IdleAdView;
}

export interface SleepWindow { from: string; to: string }
export interface IdleAd { enabled: boolean; seconds: number; volume: number }
export interface IdleAdView {
  setting: (IdleAd & { updatedAt: number }) | null;
  reported: (IdleAd & { at: number }) | null;
}

export interface MerchantDevice extends PowerState {
  id: number;
  code: string;
  name: string;
  location: string;
  status: 'bound' | 'disabled';
}

const base = (role: PowerRole, id: number) => `${role}/devices/${id}`;

export const getPowerState = (role: PowerRole, id: number) => api(`${base(role, id)}/power`) as Promise<PowerState>;
export const sendPowerCommand = (role: PowerRole, id: number, action: PowerAction) =>
  api(`${base(role, id)}/power`, { method: 'POST', body: { action } }) as Promise<PowerState>;
export const savePowerSchedule = (role: PowerRole, id: number, powerOffAt: string | null) =>
  api(`${base(role, id)}/power-schedule`, { method: 'PUT', body: { powerOffAt } }) as Promise<PowerState>;
/** 只改每日休眠，不动定时关机 */
export const saveSleepWindow = (role: PowerRole, id: number, sleepWindow: SleepWindow | null) =>
  api(`${base(role, id)}/power-schedule`, { method: 'PUT', body: { sleepWindow } }) as Promise<PowerState>;
/** 待机视频：开关、没人操作几秒后播放、音量；设备随心跳领取 */
export const saveIdleAd = (role: PowerRole, id: number, body: IdleAd) =>
  api(`${base(role, id)}/idle-ad`, { method: 'PUT', body }) as Promise<PowerState>;
export const listMerchantDevices = async (): Promise<MerchantDevice[]> =>
  ((await api('merchant/devices')) as { items: MerchantDevice[] }).items;

const ACTION_TEXT: Record<PowerAction, string> = { shutdown: '关机', restart: '重启' };
const SOURCE_TEXT: Record<PowerCommand['source'], string> = { admin: '总后台', merchant: '商家后台', schedule: '定时关机' };

/** 最近一条指令的状态说明；inFlight 表示还要继续刷新 */
export function describeCommand(cmd: PowerCommand | null): { text: string; type: 'info' | 'success' | 'warning' | 'error'; inFlight: boolean } | null {
  if (!cmd) return null;
  const action = ACTION_TEXT[cmd.action];
  const prefix = `${SOURCE_TEXT[cmd.source]}${action}：`;
  switch (cmd.status) {
    case 'pending':
      return cmd.deliveredAt
        ? { text: `${prefix}设备已收到，正在准备${action}`, type: 'info', inFlight: true }
        : { text: `${prefix}等待设备上线领取（2 分钟内有效）`, type: 'info', inFlight: true };
    case 'executing':
      return { text: `${prefix}设备已确认，正在${action}`, type: 'success', inFlight: false };
    case 'failed':
      return cmd.reason === 'UNSUPPORTED'
        ? { text: `${prefix}这台设备的客户端不支持${action}（安卓设备只能重启）`, type: 'error', inFlight: false }
        : { text: `${prefix}设备执行失败，请到现场处理`, type: 'error', inFlight: false };
    case 'expired':
      return { text: `${prefix}设备 2 分钟内没有上线，指令已作废`, type: 'warning', inFlight: false };
    case 'cancelled':
      return { text: `${prefix}已被新的指令替代`, type: 'warning', inFlight: false };
    default:
      return null;
  }
}
