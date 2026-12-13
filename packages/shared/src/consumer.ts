import {
  LOCALES,
  SIZE_SYSTEMS,
  UNIT_SYSTEMS,
  isLocale,
  isSizeSystem,
  isUnitSystem,
  type LocaleCode,
  type SizeSystem,
  type UnitSystem,
} from './units.ts';

export { LOCALES, SIZE_SYSTEMS, UNIT_SYSTEMS, isLocale, isSizeSystem, isUnitSystem };
export type { LocaleCode, SizeSystem, UnitSystem };

export type ContentKind = 'online' | 'character';
export const DEFAULT_CHARACTER_SECONDS = 20;
export const MAX_CHARACTER_SECONDS = 60;
export const isCharacterSeconds = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_CHARACTER_SECONDS;
export const CHARACTER_CATEGORIES = [
  { value: 'cartoon', label: '卡通风', aliases: ['卡通', '动漫卡通'] },
  { value: 'anime', label: '动漫风', aliases: ['动漫', '二次元'] },
  { value: 'future', label: '科幻风', aliases: ['科幻', 'AI未来'] },
  { value: 'game', label: '游戏风', aliases: ['游戏'] },
  { value: 'martial', label: '武侠风', aliases: ['武侠'] },
  { value: 'funny', label: '搞怪风', aliases: ['搞怪'] },
] as const;
export type Category = typeof CHARACTER_CATEGORIES[number]['value'];
export type AccessMode = 'test' | 'paid' | 'disabled';
export interface TestAccessView {
  id: number; kind: ContentKind; contentId: number; state: 'connecting' | 'active' | 'ended' | 'failed';
  durationSeconds: number | null;
  createdAt: number; prepareDeadlineAt: number; startedAt: number | null; deadlineAt: number | null;
  endedAt: number | null; serverNow: number;
}
export interface Content {
  id: number; title: string; imageUrl: string; sort: number; category?: Category;
  enabled?: boolean; deviceIds?: number[]; targetUrl?: string; sourceNote?: string;
}
export interface CharacterFloatingAd {
  id: number;
  type: 'image' | 'video';
  name: string;
  url: string;
  seconds: number;
  sort: number;
  sizeBytes?: number;
  enabled?: boolean;
  createdAt?: number;
  updatedAt?: number;
}
export interface OrderView {
  orderNo: string; kind: ContentKind; contentId: number; title: string; amountFen: number; durationSeconds: number | null;
  paymentStatus: 'pending' | 'paid' | 'closed';
  fulfillmentStatus: 'unused' | 'connecting' | 'active' | 'completed' | 'cancelled' | 'failed';
  refundStatus: 'none' | 'requested' | 'processing' | 'success' | 'attention';
  paymentQrSvg: string | null; pickupQrSvg: string | null; createdAt: number; expiresAt: number;
  paidAt: number | null; useExpiresAt: number | null; serverNow: number;
  deviceId?: number; transactionId?: string | null; lastErrorCode?: string | null;
}
export interface SessionView {
  id: number; orderNo: string; characterId: number; state: 'connecting' | 'active' | 'ended' | 'failed';
  durationSeconds: number;
  prepareDeadlineAt: number; startedAt: number | null; deadlineAt: number | null; endedAt: number | null; serverNow: number;
}
export interface Connection {
  temporaryApiKey: string; expireTimestamp: number | null; model: string; prompt: string; referenceImageUrl: string;
}
export interface RecordingView { url: string; qrSvg: string; expiresAt: number; durationSeconds: number }
export function isRecording(v: unknown): v is RecordingView {
  return isRecord(v) && typeof v.url === 'string' && /^https?:\/\//.test(v.url) &&
    typeof v.qrSvg === 'string' && v.qrSvg.startsWith('<svg') &&
    typeof v.expiresAt === 'number' && Number.isFinite(v.expiresAt) && isCharacterSeconds(v.durationSeconds);
}

export const SIZE_DIM_KEYS = [
  'height', 'weight', 'chest', 'waist', 'hip', 'shoulder', 'sleeve', 'garment_length', 'inseam', 'outseam',
] as const;
export type SizeDimKey = typeof SIZE_DIM_KEYS[number];
export const GARMENT_GROUPS = ['top', 'outer', 'bottom', 'dress'] as const;
export type GarmentGroup = typeof GARMENT_GROUPS[number];
export const CHART_GENDERS = ['female', 'male', 'unisex'] as const;
export type ChartGender = typeof CHART_GENDERS[number];
export const GARMENT_FITS = ['slim', 'regular', 'loose', 'oversize'] as const;
export type GarmentFit = typeof GARMENT_FITS[number];
export const MEASUREMENT_KINDS = ['body', 'garment'] as const;
export type MeasurementKind = typeof MEASUREMENT_KINDS[number];
export const SIZING_CONFIDENCES = ['high', 'medium', 'low', 'none'] as const;
export type SizingConfidence = typeof SIZING_CONFIDENCES[number];
export const BODY_SHAPES = ['H', 'X', 'A', 'O', 'V', 'unknown'] as const;
export type BodyShapeCode = typeof BODY_SHAPES[number];
export const CLOTHING_THICKNESSES = ['thin', 'regular', 'heavy_coat'] as const;
export type ClothingThickness = typeof CLOTHING_THICKNESSES[number];
export const FIT_PREFERENCES = ['slim', 'regular', 'loose'] as const;
export type FitPreference = typeof FIT_PREFERENCES[number];

export interface Bounds { min: number; max: number }
export type SizeDimMap = Partial<Record<SizeDimKey, Bounds>>;
export interface SizeRow {
  label: string;
  height: Bounds | null;
  chest: Bounds | null;
  waist: Bounds | null;
  hip: Bounds | null;
  dims?: SizeDimMap;
}
export interface SizeChart {
  id: number;
  merchantId?: number | null;
  readOnly?: boolean;
  brand: string;
  categoryId: number;
  audience: 'adult' | 'child';
  gender?: ChartGender;
  fit?: GarmentFit;
  sizeSystem?: SizeSystem;
  measurementKind: MeasurementKind;
  sourceNote: string;
  enabled: boolean;
  rows: SizeRow[];
  createdAt?: number;
  updatedAt?: number;
}
export interface CategoryRule {
  categoryId: number;
  categoryName?: string;
  garmentGroup: GarmentGroup;
  weights: Partial<Record<SizeDimKey, number>>;
  ease: Record<GarmentFit, Partial<Record<SizeDimKey, number>>>;
}
export interface DeviceSizingCalibration {
  version: 1;
  referenceHeightCm: number;
  bodyHeightNorm: number;
  footYNorm: number;
  headYNorm: number;
  shoulderTiltDeg: number;
  frameWidth: number;
  frameHeight: number;
  calibratedAt: number;
}
export interface DeviceSizingConfig {
  enabled: boolean;
  calibration: DeviceSizingCalibration | null;
}

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const number = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const nullableNumber = (v: unknown) => v === null || number(v);
const nullableText = (v: unknown) => v === null || typeof v === 'string';
const oneOf = <T extends string>(v: unknown, list: readonly T[]): v is T =>
  typeof v === 'string' && (list as readonly string[]).includes(v);

export function isContent(v: unknown): v is Content {
  return isRecord(v) && Number.isSafeInteger(v.id) && typeof v.title === 'string' && typeof v.imageUrl === 'string' && number(v.sort)
    && (v.category === undefined || CHARACTER_CATEGORIES.some(c => c.value === v.category))
    && (v.enabled === undefined || typeof v.enabled === 'boolean')
    && (v.deviceIds === undefined || (Array.isArray(v.deviceIds) && v.deviceIds.every(Number.isSafeInteger)))
    && (v.targetUrl === undefined || typeof v.targetUrl === 'string') && (v.sourceNote === undefined || typeof v.sourceNote === 'string');
}
export function isCharacterFloatingAd(v: unknown): v is CharacterFloatingAd {
  return isRecord(v)
    && typeof v.id === 'number' && Number.isSafeInteger(v.id) && v.id >= 1
    && (v.type === 'image' || v.type === 'video')
    && typeof v.name === 'string'
    && typeof v.url === 'string' && v.url.length > 0
    && typeof v.seconds === 'number' && Number.isInteger(v.seconds) && v.seconds >= 1 && v.seconds <= 120
    && number(v.sort)
    && (v.sizeBytes === undefined || number(v.sizeBytes))
    && (v.enabled === undefined || typeof v.enabled === 'boolean')
    && (v.createdAt === undefined || number(v.createdAt))
    && (v.updatedAt === undefined || number(v.updatedAt));
}
export function isOrder(v: unknown): v is OrderView {
  return isRecord(v) && typeof v.orderNo === 'string' && oneOf(v.kind, ['online', 'character']) &&
    number(v.contentId) && typeof v.title === 'string' && v.amountFen === 100 &&
    (v.kind === 'character' ? isCharacterSeconds(v.durationSeconds) : v.durationSeconds === null) &&
    oneOf(v.paymentStatus, ['pending', 'paid', 'closed']) &&
    oneOf(v.fulfillmentStatus, ['unused', 'connecting', 'active', 'completed', 'cancelled', 'failed']) &&
    oneOf(v.refundStatus, ['none', 'requested', 'processing', 'success', 'attention']) &&
    nullableText(v.paymentQrSvg) && nullableText(v.pickupQrSvg) &&
    number(v.createdAt) && number(v.expiresAt) && number(v.serverNow) && nullableNumber(v.paidAt) && nullableNumber(v.useExpiresAt) &&
    (v.deviceId === undefined || number(v.deviceId)) && (v.transactionId === undefined || nullableText(v.transactionId)) &&
    (v.lastErrorCode === undefined || nullableText(v.lastErrorCode));
}
export function isSession(v: unknown): v is SessionView {
  return isRecord(v) && number(v.id) && number(v.characterId) && typeof v.orderNo === 'string' &&
    oneOf(v.state, ['connecting', 'active', 'ended', 'failed']) && number(v.prepareDeadlineAt) && isCharacterSeconds(v.durationSeconds) &&
    number(v.serverNow) && nullableNumber(v.startedAt) && nullableNumber(v.deadlineAt) && nullableNumber(v.endedAt);
}
export function isConnection(v: unknown): v is Connection {
  return isRecord(v) && typeof v.temporaryApiKey === 'string' && typeof v.model === 'string' &&
    typeof v.prompt === 'string' && typeof v.referenceImageUrl === 'string' && nullableNumber(v.expireTimestamp);
}
export function isAccessMode(v: unknown): v is AccessMode { return v === 'test' || v === 'paid' || v === 'disabled'; }
export function isTestAccess(v: unknown): v is TestAccessView {
  return isRecord(v) && Number.isSafeInteger(v.id) && oneOf(v.kind, ['online', 'character']) &&
    Number.isSafeInteger(v.contentId) && oneOf(v.state, ['connecting', 'active', 'ended', 'failed']) &&
    (v.kind === 'character' ? isCharacterSeconds(v.durationSeconds) : v.durationSeconds === null) &&
    number(v.createdAt) && number(v.prepareDeadlineAt) && number(v.serverNow) &&
    nullableNumber(v.startedAt) && nullableNumber(v.deadlineAt) && nullableNumber(v.endedAt);
}
function isBounds(v: unknown): v is Bounds | null {
  return v === null || (isRecord(v) && number(v.min) && number(v.max) && v.min > 0 && v.min <= v.max);
}
function isDimMap(v: unknown): v is SizeDimMap {
  if (!isRecord(v)) return false;
  for (const [k, val] of Object.entries(v)) {
    if (!oneOf(k, SIZE_DIM_KEYS)) return false;
    if (val === undefined || val === null) continue;
    if (!isRecord(val) || !number(val.min) || !number(val.max) || val.min <= 0 || val.min > val.max) return false;
  }
  return true;
}
export function isSizeRow(v: unknown): v is SizeRow {
  return isRecord(v) && typeof v.label === 'string'
    && isBounds(v.height) && isBounds(v.chest) && isBounds(v.waist) && isBounds(v.hip)
    && (v.dims === undefined || isDimMap(v.dims));
}
export function isChart(v: unknown): v is SizeChart {
  return isRecord(v) && number(v.id) && typeof v.brand === 'string' && number(v.categoryId)
    && oneOf(v.audience, ['adult', 'child'])
    && (v.gender === undefined || oneOf(v.gender, CHART_GENDERS))
    && (v.fit === undefined || oneOf(v.fit, GARMENT_FITS))
    && (v.sizeSystem === undefined || isSizeSystem(v.sizeSystem))
    && (v.merchantId === undefined || v.merchantId === null || Number.isSafeInteger(v.merchantId))
    && (v.readOnly === undefined || typeof v.readOnly === 'boolean')
    && oneOf(v.measurementKind, MEASUREMENT_KINDS) && typeof v.sourceNote === 'string'
    && typeof v.enabled === 'boolean' && Array.isArray(v.rows) && v.rows.every(isSizeRow);
}
export function isCalibration(v: unknown): v is DeviceSizingCalibration {
  return isRecord(v)
    && v.version === 1
    && number(v.referenceHeightCm) && v.referenceHeightCm >= 100 && v.referenceHeightCm <= 220
    && number(v.bodyHeightNorm) && v.bodyHeightNorm >= 0.30 && v.bodyHeightNorm <= 1.75
    && number(v.footYNorm) && v.footYNorm >= 0.50 && v.footYNorm <= 1.85
    && number(v.headYNorm) && v.headYNorm >= 0.005 && v.headYNorm <= 0.50
    && v.footYNorm > v.headYNorm
    && number(v.shoulderTiltDeg) && v.shoulderTiltDeg >= -15 && v.shoulderTiltDeg <= 15
    && number(v.frameWidth) && v.frameWidth >= 160 && v.frameWidth <= 4096
    && number(v.frameHeight) && v.frameHeight >= 160 && v.frameHeight <= 4096
    && number(v.calibratedAt) && v.calibratedAt >= 0;
}
export function isCategoryRule(v: unknown): v is CategoryRule {
  if (!isRecord(v) || !Number.isSafeInteger(v.categoryId) || !oneOf(v.garmentGroup, GARMENT_GROUPS)) return false;
  if (!isRecord(v.weights) || !isRecord(v.ease)) return false;
  for (const [k, val] of Object.entries(v.weights)) {
    if (!oneOf(k, SIZE_DIM_KEYS) || !number(val) || val < 0) return false;
  }
  for (const fit of GARMENT_FITS) {
    const entry = v.ease[fit];
    if (!isRecord(entry)) return false;
    for (const [k, val] of Object.entries(entry)) {
      if (!oneOf(k, SIZE_DIM_KEYS) || !number(val) || val < -10 || val > 50) return false;
    }
  }
  return true;
}
export function invalid(): never { throw new Error('服务返回的数据格式不正确，请刷新后重试'); }
