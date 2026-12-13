import type { IpRule } from '../security/types.ts';

export const pageProperties = {
  page: { type: 'integer', minimum: 1, default: 1 },
  pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
};
export const idParams = { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } };
export function ruleView(r: IpRule, now: number) {
  return { id: r.id, cidr: r.cidr, kind: r.kind, source: r.source, reason: r.reason,
    signal: r.signal, hits: r.hits, strikes: r.strikes, expiresAt: r.expires_at,
    createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
    active: r.expires_at === null || r.expires_at > now };
}
