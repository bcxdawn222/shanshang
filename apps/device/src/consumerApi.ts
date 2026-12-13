import { errorMessage, request } from './api.js';
import {
  invalid,
  isAccessMode,
  isCalibration,
  isCategoryRule,
  isCharacterFloatingAd,
  isChart,
  isConnection,
  isContent,
  isOrder,
  isRecord,
  isRecording,
  isSession,
  isTestAccess,
  type BodyShapeCode,
  type CategoryRule,
  type CharacterFloatingAd,
  type ContentKind,
  type DeviceSizingCalibration,
  type SizingConfidence,
} from '../../../packages/shared/src/consumer.ts';
import type { Content } from '../../../packages/shared/src/consumer.ts';
interface Catalog {
  online: Content[]; characters: Content[]; characterAds: CharacterFloatingAd[];
  paymentAvailable: boolean; onlineEnabled: boolean; characterEnabled: boolean;
  accessMode: { online: 'test' | 'paid' | 'disabled'; character: 'test' | 'paid' | 'disabled' };
}
let catalogCache: { value: Catalog; at: number } | null = null;
export function invalidateCatalog() { catalogCache = null; }
export function getCachedCharacterAds(): CharacterFloatingAd[] {
  return catalogCache?.value.characterAds ?? [];
}
export function hasCatalogCache(): boolean {
  return catalogCache !== null;
}
function responseError(status: number, data: unknown, fallback: string) {
  const businessCode = isRecord(data) && isRecord(data.error) && typeof data.error.code === 'string'
    ? data.error.code : undefined;
  return Object.assign(new Error(errorMessage(data, fallback)), {
    code: 'CONSUMER_REQUEST_FAILED', details: { http_status: status, business_code: businessCode },
  });
}
export async function uploadCharacterRecording(id: number, free: boolean, video: Blob) {
  const form = new FormData();
  form.append('video', video, video.type.startsWith('video/mp4') ? 'recording.mp4' : 'recording.webm');
  const r = await request(`device/${free ? 'consumer-test-access' : 'character-sessions'}/${id}/recording`,
    { method: 'POST', form, timeoutMs: 180000 });
  if (r.status < 200 || r.status >= 300) throw responseError(r.status, r.data, '视频上传失败，请重试');
  const data: unknown = r.data;
  return isRecord(data) && isRecording(data.recording) ? data.recording : invalid();
}
export async function consumerRequest(path: string, body?: object) {
  const response = await request(path, body === undefined ? {} : { method: 'POST', body });
  if (response.status < 200 || response.status >= 300) throw responseError(response.status, response.data, '请求失败，请核验原订单');
  const data: unknown = response.data;
  return data;
}
export async function loadCatalog({ force = false, signal }: { force?: boolean; signal?: AbortSignal } = {}): Promise<Catalog> {
  if (!force && catalogCache && Date.now() - catalogCache.at < 60_000) return catalogCache.value;
  let response: Awaited<ReturnType<typeof request>>;
  try { response = await request('device/consumer-catalog', { signal }); }
  catch (error) { if (!force && catalogCache) return catalogCache.value; throw error; }
  if (response.status < 200 || response.status >= 300) {
    if ([401, 403].includes(response.status)) catalogCache = null;
    throw responseError(response.status, response.data, '目录同步失败');
  }
  const r: unknown = response.data;
  if (signal?.aborted) throw new DOMException('目录同步已暂停', 'AbortError');
  if (!isRecord(r) || !Array.isArray(r.online) || !r.online.every(isContent) || !Array.isArray(r.characters) ||
      !r.characters.every(isContent) ||
      typeof r.paymentAvailable !== 'boolean' || typeof r.onlineEnabled !== 'boolean' ||
      typeof r.characterEnabled !== 'boolean' || !isRecord(r.accessMode) ||
      !isAccessMode(r.accessMode.online) || !isAccessMode(r.accessMode.character)) return invalid();
  const characterAds = r.characterAds === undefined ? []
    : Array.isArray(r.characterAds) && r.characterAds.every(isCharacterFloatingAd) ? r.characterAds : invalid();
  const value: Catalog = { online: r.online, characters: r.characters,
    characterAds,
    paymentAvailable: r.paymentAvailable,
    onlineEnabled: r.onlineEnabled, characterEnabled: r.characterEnabled,
    accessMode: { online: r.accessMode.online, character: r.accessMode.character } };
  catalogCache = { value, at: Date.now() }; return value;
}
export async function verifyCharacterInvite(inviteCode: string) {
  const r = await consumerRequest('device/character-invite', { inviteCode });
  if (!isRecord(r) || r.ok !== true) return invalid();
}
export async function beginTest(kind: ContentKind, contentId: number, requestId: string, durationSeconds?: number, inviteCode?: string) {
  const r = await consumerRequest('device/consumer-test-access', { kind, contentId, requestId, durationSeconds, inviteCode });
  if (!isRecord(r) || !isTestAccess(r.access) || !(r.connection === null || isConnection(r.connection)) ||
      (kind === 'online' && typeof r.targetUrl !== 'string')) return invalid();
  const connection = isConnection(r.connection) ? r.connection : null;
  return { access: r.access, connection, targetUrl: typeof r.targetUrl === 'string' ? r.targetUrl : null };
}
export async function testAction(id: number, action: string, body: object = {}) {
  const r = await consumerRequest(`device/consumer-test-access/${id}/${action}`, body);
  return isRecord(r) && isTestAccess(r.access) ? r.access : invalid();
}
export async function orderRequest(path: string, body?: object) {
  const r = await consumerRequest(path, body);
  return isRecord(r) && isOrder(r.order) ? r.order : invalid();
}
export const buy = (kind: ContentKind, contentId: number, requestId: string, durationSeconds?: number, inviteCode?: string) =>
  orderRequest('device/consumer-orders', { requestId, kind, contentId, durationSeconds, inviteCode });
export async function beginCharacter(orderNo: string, inviteCode?: string) {
  const r = await consumerRequest('device/character-sessions', { orderNo, inviteCode });
  if (!isRecord(r) || !isSession(r.session)) return invalid();
  if (isConnection(r.connection)) return { session: r.session, connection: r.connection };
  if (r.connection === null) return { session: r.session, connection: null };
  return invalid();
}
export async function characterAction(id: number, action: string, body: object = {}) {
  const r = await consumerRequest(`device/character-sessions/${id}/${action}`, body);
  return isRecord(r) && isSession(r.session) ? r.session : invalid();
}
export interface DeviceSizingGarment {
  id: number;
  title: string;
  gender: 'female' | 'male' | 'kid';
  categoryId: number;
  categoryName: string;
  imagePath: string;
  sizeChartId: number | null;
}

export async function loadSizeCharts() {
  const r = await consumerRequest('device/size-charts');
  if (!isRecord(r) || !Array.isArray(r.items) || !r.items.every(isChart) || !Array.isArray(r.garments)) return invalid();
  const rules: CategoryRule[] = Array.isArray(r.rules) && r.rules.every(isCategoryRule) ? r.rules : [];
  const garments: DeviceSizingGarment[] = r.garments.map((g: unknown) => {
    if (!isRecord(g) || typeof g.id !== 'number' || typeof g.title !== 'string' ||
        (g.sizeChartId !== null && typeof g.sizeChartId !== 'number')) return invalid();
    const gender = g.gender === 'male' || g.gender === 'kid' ? g.gender : 'female';
    return {
      id: g.id,
      title: g.title,
      gender,
      categoryId: typeof g.categoryId === 'number' ? g.categoryId : 0,
      categoryName: typeof g.categoryName === 'string' ? g.categoryName : '',
      imagePath: typeof g.imagePath === 'string' ? g.imagePath : '',
      sizeChartId: typeof g.sizeChartId === 'number' ? g.sizeChartId : null,
    };
  });
  return { items: r.items, rules, garments };
}

export async function saveSizingCalibration(payload: {
  pin: string;
  referenceHeightCm: number;
  headYNorm: number;
  footYNorm: number;
  shoulderTiltDeg: number;
  frameWidth: number;
  frameHeight: number;
}): Promise<DeviceSizingCalibration> {
  const response = await request('device/sizing/calibration', { method: 'PUT', body: payload, timeoutMs: 10_000 });
  if (response.status < 200 || response.status >= 300) {
    throw responseError(response.status, response.data, '保存机位标定失败');
  }
  const data: unknown = response.data;
  if (!isRecord(data) || !isCalibration(data.calibration)) return invalid();
  return data.calibration;
}

export async function clearSizingCalibration(pin: string): Promise<void> {
  const response = await request('device/sizing/calibration', { method: 'DELETE', body: { pin }, timeoutMs: 10_000 });
  if (response.status < 200 || response.status >= 300) {
    throw responseError(response.status, response.data, '清除机位标定失败');
  }
}

export async function reportSizingEvent(payload: {
  requestId: string;
  categoryId?: number | null;
  garmentId?: number | null;
  recommendedLabel?: string | null;
  alternateLabel?: string | null;
  confidence: SizingConfidence;
  bodyShape: BodyShapeCode;
  usedSideView: boolean;
  manualAdjusted: boolean;
  durationBucket: 'fast' | 'normal' | 'slow';
}): Promise<void> {
  try {
    const response = await request('device/sizing-events', { method: 'POST', body: payload, timeoutMs: 8000 });
    if (response.status < 200 || response.status >= 300) {
      console.warn('[sizing] 匿名尺码统计上报未成功', response.status);
    }
  } catch (error) {
    console.warn('[sizing] 匿名尺码统计上报失败', error);
  }
}
