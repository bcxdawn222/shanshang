import type {
  BodyEstimateResult,
  BodyShapeResult,
  SizeMatchResult,
} from '../../../../packages/shared/src/bodySizingEngine.ts';
import type { FitPreference } from '../../../../packages/shared/src/consumer.ts';

/**
 * 当前顾客体型与推荐尺码纯内存会话。
 * 绝不写入 localStorage / sessionStorage；离开、待机超时或 pagehide 自动清空，避免后一位顾客看到前一位顾客的数据。
 */
export interface ActiveSizingSession {
  estimate: BodyEstimateResult;
  bodyShape: BodyShapeResult;
  fitPreference: FitPreference;
  matchesByGarmentId: Map<number, SizeMatchResult>;
  updatedAt: number;
}

const SESSION_TTL_MS = 3 * 60_000;
let active: ActiveSizingSession | null = null;

export function setSizingSession(session: Omit<ActiveSizingSession, 'updatedAt'>) {
  active = {
    ...session,
    matchesByGarmentId: new Map(session.matchesByGarmentId),
    updatedAt: Date.now(),
  };
}

export function getSizingSession(): ActiveSizingSession | null {
  if (!active) return null;
  if (Date.now() - active.updatedAt > SESSION_TTL_MS) {
    active = null;
    return null;
  }
  return active;
}

export function getGarmentSessionMatch(garmentId: number): { match: SizeMatchResult | null; shapeLabel: string } | null {
  const s = getSizingSession();
  if (!s) return null;
  return {
    match: s.matchesByGarmentId.get(garmentId) ?? null,
    shapeLabel: s.bodyShape.shapeLabel,
  };
}

export function clearSizingSession() {
  active = null;
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', clearSizingSession);
}
