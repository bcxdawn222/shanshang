const CLOSE_REASONS = new Set(['idle_timeout', 'duration_limit', 'token_expired', 'quota_exhausted',
  'user_closed', 'server_error', 'session_expired', 'unrecognized']);
const REASONS = new Set(['client', 'session_inactive', 'heartbeat_error', 'overloaded', 'error', 'connect_failed']);

export function disconnectError(reason, details = {}, previous = null) {
  if (previous) return previous;
  const close = details.server_close_reason;
  let message = '试穿连接已断开';
  let retryable = true;
  if (close === 'quota_exhausted') {
    message = '实时试穿算力额度已耗尽，请管理员核对余额及临时密钥额度';
    retryable = false;
  } else if (close === 'token_expired' || close === 'session_expired') {
    message = '试穿密钥或会话已过期，请重新试穿';
    retryable = false;
  } else if (close === 'duration_limit') {
    message = '试穿服务已达到单次时长上限';
    retryable = false;
  } else if (details.reason_code === 'remote_first_frame_timeout') {
    message = '暂未返回画面，请稍后重试';
  } else if (reason === 'heartbeat_error') {
    message = '试穿心跳请求失败，请检查设备网络连接';
  } else if (details.reason_code === 'rtc_async_error') {
    message = `实时视频连接失败${details.rtc_error_code ? `（${String(details.rtc_error_code).slice(0, 20)}）` : ''}`;
  } else if (reason === 'overloaded') {
    message = '实时画面传输中断，请检查摄像头与网络';
  }
  return Object.assign(new Error(message), { retryable, details });
}

/** 只收集固定的诊断代码，不包含图片、密钥或自由文本。 */
export function tryonDiagnostic(error, reason = 'connect_failed') {
  const result = { reason: REASONS.has(reason) ? reason : 'error' };
  const fields = [['errorCode', error?.code], ['reasonCode', error?.details?.reason_code],
    ['failureStage', error?.details?.failure_stage], ['rtcErrorCode', error?.details?.rtc_error_code],
    ['httpStatus', error?.details?.http_status ?? error?.httpStatus],
    ['businessCode', error?.details?.business_code ?? error?.apiCode]];
  for (const [key, value] of fields) {
    if (value === undefined || value === null) continue;
    const code = String(value);
    if (/^[A-Za-z0-9_.:-]{1,80}$/.test(code) && !/^(uk|tk)-/i.test(code)) result[key] = code;
  }
  const close = error?.details?.server_close_reason;
  if (CLOSE_REASONS.has(close)) result.serverCloseReason = close;
  return result;
}
