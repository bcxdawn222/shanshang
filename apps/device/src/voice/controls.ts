export type PageName = 'home' | 'recommend' | 'recommend_result' | 'tryon' | 'other';
export type Gender = 'female' | 'male' | 'kid';
export interface RecommendArgs { gender: Gender; occasion?: string; feeling?: string; refresh: boolean }
export interface PageContext {
  page: PageName;
  visibleGarmentIds: number[];
  occasionKeys: string[];
  feelingKeys: string[];
  tryon?: { currentGarmentId: number; canSnapshot: boolean };
  recommend?: { gender?: Gender; occasion?: string; feeling?: string };
}
export type ToolName = 'recommend_garments' | 'try_on_garment' | 'tryon_step' | 'take_snapshot';
export interface Command {
  turnId: string;
  commandId: string;
  generation: number;
  tool: ToolName;
  args: unknown;
}
export type AckStatus = 'accepted' | 'completed' | 'confirmed_pending' | 'busy' | 'rejected' | 'failed';
export type AckReason = 'STALE_GENERATION' | 'NOT_VISIBLE' | 'INVALID_ARGS' | 'THROTTLED' | 'SWITCHING'
  | 'USER_CANCELLED' | 'CONFIRM_TIMEOUT' | 'SNAPSHOT_UNAVAILABLE' | 'PAGE_MISMATCH' | 'EXEC_ERROR';
export interface Ack { status: AckStatus; reason?: AckReason }
export type Selection = { status: 'busy' } | { status: 'accepted'; completed: Promise<'completed' | 'failed'> };
export interface TryonControl {
  context(): NonNullable<PageContext['tryon']> & { visibleGarmentIds: number[]; isBusy: boolean };
  select(id: number): Selection;
  openSnapshot(): boolean;
}
export interface BrowseControl {
  root: HTMLElement;
  visibleGarmentIds(): number[];
  enter(id: number): void;
}
export interface RecommendControl {
  context(): NonNullable<PageContext['recommend']>;
  refresh(garments: readonly unknown[]): void;
}

let generation = 0;
let active = false;
let tryon: TryonControl | undefined;
let browse: BrowseControl | undefined;
let recommendation: RecommendControl | undefined;
const listeners = new Set<() => void>();

export const getGeneration = () => generation;
export function advanceGeneration() {
  generation = (generation + 1) % 2147483648;
  for (const listener of listeners) listener();
}
export function onGenerationChange(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function registerTryonControl(value: TryonControl) {
  tryon = value;
  return () => { if (tryon === value) tryon = undefined; };
}
export function registerBrowseControl(value: BrowseControl) { browse = value; }
export function registerRecommendControl(value: RecommendControl) {
  recommendation = value;
  return () => { if (recommendation === value) recommendation = undefined; };
}
export const getTryonControl = () => tryon;
export const getBrowseControl = () => browse?.root.isConnected ? browse : undefined;
export const getRecommendControl = () => recommendation;
export const isVoiceActive = () => active;
export function setVoiceActive(value: boolean) {
  if (active === value) return;
  active = value;
  window.dispatchEvent(new Event('shanshang:voice-activity'));
}
export const VOICE_PREFERENCE_KEY = 'shanshang.voice-agent-enabled.v1';
export function voicePreferenceEnabled() {
  return localStorage.getItem(VOICE_PREFERENCE_KEY) === '1';
}
export function saveVoicePreference(value: boolean) {
  localStorage.setItem(VOICE_PREFERENCE_KEY, value ? '1' : '0');
  window.dispatchEvent(new Event('shanshang:voice-preference'));
}
