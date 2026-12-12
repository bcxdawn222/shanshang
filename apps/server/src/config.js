import path from 'node:path';
import { createHash } from 'node:crypto';

function int(value, fallback) {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
}

/** 从环境变量读取配置；测试时可以传入自定义 env 对象 */
export function loadConfig(env = process.env) {
  const paymentMockEnabled = env.PAYMENT_MOCK_ENABLED === '1';
  if (env.NODE_ENV === 'production' && paymentMockEnabled) {
    throw new Error('PAYMENT_MOCK_ENABLED=1 is not allowed in production');
  }
  const adVideoLimit = env.AD_VIDEO_MAX_BYTES ?? '2147483648';
  const adVideoMaxBytes = Number(adVideoLimit);
  if (!/^\d+$/.test(adVideoLimit) || !Number.isSafeInteger(adVideoMaxBytes) || adVideoMaxBytes <= 0) {
    throw new Error('AD_VIDEO_MAX_BYTES 必须为正整数');
  }
  const dataDir = path.resolve(env.DATA_DIR || 'data');
  const characterInviteCode = env.CONSUMER_CHARACTER_INVITE_CODE || '';
  if (characterInviteCode && !/^[a-zA-Z0-9_-]{8,64}$/.test(characterInviteCode))
    throw new Error('CONSUMER_CHARACTER_INVITE_CODE 必须为 8～64 位字母、数字、下划线或连字符');
  const testIds = (env.CONSUMER_TEST_DEVICE_IDS || '').trim();
  if (testIds && !/^[1-9]\d*(?:\s*,\s*[1-9]\d*)*$/.test(testIds))
    throw new Error('CONSUMER_TEST_DEVICE_IDS必须为逗号分隔的正整数设备ID');
  const testDeviceIds = testIds ? [...new Set(testIds.split(',').map(Number))] : [];
  if (!testDeviceIds.every(Number.isSafeInteger)) throw new Error('测试设备ID超出有效范围');
  const agentIds = (env.VOICE_AGENT_DEVICE_IDS || '').trim();
  if (agentIds && !/^[1-9]\d*(?:\s*,\s*[1-9]\d*)*$/.test(agentIds))
    throw new Error('VOICE_AGENT_DEVICE_IDS必须为逗号分隔的正整数设备ID');
  const deviceIds = agentIds ? [...new Set(agentIds.split(',').map(Number))] : [];
  if (!deviceIds.every(Number.isSafeInteger)) throw new Error('语音设备ID超出有效范围');
  const provider = env.VOICE_AGENT_PROVIDER || 'mock';
  if (!['mock', 'dashscope', 'openai_compat'].includes(provider)) throw new Error('VOICE_AGENT_PROVIDER 无效');
  const allowFree = env.VOICE_AGENT_ALLOW_FREE === '1';
  const fastIntent = env.VOICE_AGENT_FAST_INTENT === '1';
  const reasoningEffort = (env.VOICE_AGENT_REASONING_EFFORT || '').trim();
  if (reasoningEffort && !['none', 'minimal', 'low', 'medium', 'high'].includes(reasoningEffort))
    throw new Error('VOICE_AGENT_REASONING_EFFORT 无效');
  const agentString = key => {
    const value = (env[`VOICE_AGENT_${key}`] || '').trim();
    if (provider !== 'mock' && !value) throw new Error(`VOICE_AGENT_${key} 必填`);
    return value;
  };
  const agentOptionalUrl = (key, fallback) => {
    const raw = (env[`VOICE_AGENT_${key}`] || '').trim().replace(/\/+$/, '');
    const value = raw || fallback;
    if (value) {
      const url = new URL(value);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
        throw new Error(`VOICE_AGENT_${key} 必须是不含凭据及查询参数的HTTP地址`);
    }
    return value;
  };
  const agentPrice = key => {
    const raw = env[`VOICE_AGENT_PRICE_${key}_MICRO`] ?? '0';
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || (provider !== 'mock' && !allowFree && value <= 0))
      throw new Error(`VOICE_AGENT_PRICE_${key}_MICRO 必须为有效单价`);
    return value;
  };
  const agentBudget = (key, fallback) => {
    const raw = env[`VOICE_AGENT_${key}_DAILY_YUAN`] ?? fallback;
    if (!/^\d+(?:\.\d{1,6})?$/.test(String(raw)))
      throw new Error(`VOICE_AGENT_${key}_DAILY_YUAN 必须为正金额`);
    const [yuan, fraction = ''] = String(raw).split('.');
    const value = Number(yuan) * 1000000 + Number(fraction.padEnd(6, '0'));
    if (!Number.isSafeInteger(value) || value <= 0)
      throw new Error(`VOICE_AGENT_${key}_DAILY_YUAN 必须为正金额`);
    return value;
  };
  const baseUrl = agentOptionalUrl('BASE_URL', agentString('BASE_URL').replace(/\/+$/, ''));
  const apiKey = agentString('API_KEY');
  const voiceAgent = {
    deviceIds, provider, apiKey, baseUrl,
    asrApiKey: (env.VOICE_AGENT_ASR_API_KEY || '').trim() || apiKey,
    asrBaseUrl: agentOptionalUrl('ASR_BASE_URL', baseUrl),
    ttsApiKey: (env.VOICE_AGENT_TTS_API_KEY || '').trim() || apiKey,
    ttsBaseUrl: agentOptionalUrl('TTS_BASE_URL', baseUrl),
    asrModel: agentString('ASR_MODEL'), llmModel: agentString('LLM_MODEL'),
    ttsModel: agentString('TTS_MODEL'), ttsVoice: agentString('TTS_VOICE'),
    devText: env.VOICE_AGENT_DEV_TEXT === '1', allowFree, fastIntent, reasoningEffort,
    deviceDailyMicro: agentBudget('DEVICE', '5'), globalDailyMicro: agentBudget('GLOBAL', '20'),
    priceAsrSecMicro: agentPrice('ASR_SEC'), priceLlmIn1kMicro: agentPrice('LLM_IN_1K'),
    priceLlmOut1kMicro: agentPrice('LLM_OUT_1K'), priceTtsCharMicro: agentPrice('TTS_CHAR'),
  };
  const modeEnv = env.SECURITY_MODE?.trim() || undefined;
  if (modeEnv && !['off', 'observe', 'enforce'].includes(modeEnv)) throw new Error('SECURITY_MODE 无效');
  const rtBearerPolicy = env.SECURITY_RT_BEARER?.trim() || 'warn';
  if (!['warn', 'require'].includes(rtBearerPolicy)) throw new Error('SECURITY_RT_BEARER 无效');
  const canarySha256 = (env.SECURITY_CANARY_SHA256 || '').split(',').map(v => v.trim().toLowerCase()).filter(Boolean);
  if (canarySha256.some(v => !/^[a-f0-9]{64}$/.test(v))) throw new Error('SECURITY_CANARY_SHA256 无效');
  const bypassSha256 = (env.DEVTOOL_BYPASS_SHA256 || '').trim().toLowerCase() ||
    (env.DEVTOOL_BYPASS_SECRET ? createHash('sha256').update(env.DEVTOOL_BYPASS_SECRET).digest('hex') : '');
  if (bypassSha256 && !/^[a-f0-9]{64}$/.test(bypassSha256)) throw new Error('DEVTOOL_BYPASS_SHA256 无效');
  const xmaxConfigured = Boolean((env.XMAX_API_KEY || '').trim() && (env.XMAX_API_BASE || '').trim());
  const tryonBillingModeEnv = (env.TRYON_BILLING_MODE || '').trim();
  if (tryonBillingModeEnv && !['authoritative', 'hybrid'].includes(tryonBillingModeEnv)) {
    throw new Error('TRYON_BILLING_MODE 无效');
  }
  const tryonMode = tryonBillingModeEnv || (xmaxConfigured ? 'authoritative' : 'hybrid');
  const allowLegacyRtToken = env.ALLOW_LEGACY_RT_TOKEN === '1';
  const defaultMaintenancePin = (env.DEVICE_MAINTENANCE_PIN || '').trim();
  if (defaultMaintenancePin && !/^\d{6}$/.test(defaultMaintenancePin)) {
    throw new Error('DEVICE_MAINTENANCE_PIN 必须为 6 位数字');
  }
  return {
    host: env.HOST || '127.0.0.1',
    port: int(env.PORT, 8300),
    dataDir,
    adVideoMaxBytes,
    adminUiMode: env.ADMIN_UI_MODE === 'overseas' ? 'overseas' : 'domestic',
    adminPortalUrl: (env.ADMIN_PORTAL_URL || '').trim(),
    paymentMockEnabled,
    paymentProviders: Object.fromEntries(['OVERSEAS', 'FACTORY'].map(name => [name, {
      enabled: env[`PAYMENT_${name}_ENABLED`] === '1',
      merchantId: env[`PAYMENT_${name}_MERCHANT_ID`] || '',
      apiKey: env[`PAYMENT_${name}_API_KEY`] || '',
      notifyUrl: env[`PAYMENT_${name}_NOTIFY_URL`] || '',
      currencies: (env[`PAYMENT_${name}_CURRENCIES`] || '').split(',').map(value => value.trim()).filter(Boolean),
    }])),
    dbFile: env.DB_FILE || path.join(dataDir, 'shanshang.db'),
    trustProxy: env.TRUST_PROXY === '1',
    cookieSecure: env.COOKIE_SECURE === '1',
    sessionTtlMs: int(env.SESSION_TTL_HOURS, 168) * 3600_000,
    adminUsername: env.ADMIN_USERNAME || '',
    adminPassword: env.ADMIN_PASSWORD || '',
    security: { modeEnv, rtBearerPolicy, canarySha256, bypassSha256 },
    billing: { tryonMode, allowLegacyRtToken },
    deviceMaintenance: { defaultPin: defaultMaintenancePin },
    voiceAgent,
    consumer: {
      onlineEnabled: env.CONSUMER_ONLINE_ENABLED === '1',
      characterEnabled: env.CONSUMER_CHARACTER_ENABLED === '1',
      characterInviteHash: characterInviteCode ? createHash('sha256').update(characterInviteCode).digest('hex') : '',
      characterModel: 'x2.1',
      testDeviceIds,
    },
    wechat: {
      enabled: env.WECHAT_PAY_ENABLED === '1',
      appid: env.WECHAT_APP_ID || '',
      mchid: env.WECHAT_MCH_ID || '',
      serial: env.WECHAT_CERT_SERIAL || '',
      privateKeyPath: env.WECHAT_PRIVATE_KEY_PATH || '',
      publicKeyId: env.WECHAT_PUBLIC_KEY_ID || '',
      publicKeyPath: env.WECHAT_PUBLIC_KEY_PATH || '',
      apiV3Key: env.WECHAT_API_V3_KEY || '',
      notifyUrl: env.WECHAT_NOTIFY_URL || '',
    },
    // 快照二维码用的外网地址（如 https://example.com/sl），去掉末尾 /；为空时按请求推算（仅本地开发）
    publicBaseUrl: (env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, ''),
    xmax: {
      apiKey: env.XMAX_API_KEY || '',
      apiBase: (env.XMAX_API_BASE || '').replace(/\/+$/, ''),
      keyExpireSeconds: int(env.XMAX_KEY_EXPIRE_SECONDS, 3600),
      keyPointsLimit: int(env.XMAX_KEY_POINTS_LIMIT, 200),
      tryonModel: env.XMAX_TRYON_MODEL || 'x2.1',
    },
  };
}
