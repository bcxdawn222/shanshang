import { sha256 } from './tokens.js';
import { HttpError } from './http.js';
import { normalizeIp } from '../security/ipRules.ts';

// 设备在线窗口为 2 分钟，15 秒写节流既保持实时在线判断准确，又大幅降低每次请求写库造成的 SQLite 锁争用
const LAST_SEEN_THROTTLE_MS = 15_000;
const observedByDb = new WeakMap();

/** @param {{db: import('../payments/types.ts').Db, now: () => number, security?: import('../security/index.ts').Security}} ctx */
export function deviceAuthFor({ db, now, security }) {
  const findDevice = db.prepare('SELECT * FROM device WHERE secret_hash = ?');
  const touchDevice = db.prepare('UPDATE device SET last_seen_at = ?, last_seen_ip = ?, hw_hash = ? WHERE id = ?');
  if (!observedByDb.has(db)) observedByDb.set(db, new Map());
  const observed = observedByDb.get(db);
  return async request => {
    const match = /^Bearer\s+(\S+)$/.exec(request.headers.authorization ?? '');
    if (!match) throw new HttpError(401, 'DEVICE_UNAUTHENTICATED', '缺少设备凭证');
    const device = findDevice.get(sha256(match[1]));
    if (!device) throw new HttpError(401, 'DEVICE_UNAUTHENTICATED', '设备凭证无效');
    const t = now(), ip = normalizeIp(request.ip);
    request.device = device;
    if (device.status === 'bound') security?.rules.touchDevice(ip, device);
    const hardware = request.headers['x-device-hw'];
    const hwHash = typeof hardware === 'string' && /^[a-fA-F0-9]{64}$/.test(hardware) ? hardware.toLowerCase() : device.hw_hash;
    if (hwHash && device.hw_hash && hwHash !== device.hw_hash) security?.signals.record('hw.change', request);
    if (device.last_seen_at == null || t - device.last_seen_at >= LAST_SEEN_THROTTLE_MS ||
      t < device.last_seen_at || device.last_seen_ip !== ip || device.hw_hash !== hwHash) {
      touchDevice.run(t, ip, hwHash, device.id);
      device.last_seen_at = t;
      device.last_seen_ip = ip;
      device.hw_hash = hwHash;
    }
    const previous = observed.get(device.id);
    if (previous && previous.ip !== ip && t - previous.at < 5 * 60_000)
      security?.signals.record('dev.multi_ip', request);
    observed.set(device.id, { ip, at: t });
  };
}

export function requireBound(request) {
  if (request.device.status !== 'bound') throw new HttpError(403, 'DEVICE_NOT_BOUND', '设备未绑定或已停用');
}
