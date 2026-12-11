import type { FastifyInstance } from 'fastify';
import { deviceAuthFor, requireBound } from '../lib/deviceGuard.js';
import { requireAccount } from '../lib/guards.js';
import { HttpError } from '../lib/http.js';
import { inviteCodeField, requireCharacterInvite } from '../consumer/characterInvite.ts';
import { writeAudit } from '../lib/audit.js';
import { endTest, startTest, testFor, testView, tickTest, type TestAccess } from '../consumer/testAccess.ts';
import type { Context, Kind } from '../consumer/types.ts';
import { MAX_CHARACTER_SECONDS } from '../../../../packages/shared/src/consumer.ts';

export default async function consumerTestAccess(app: FastifyInstance, { ctx }: { ctx: Context }) {
  const auth = [deviceAuthFor(ctx), async (req: Parameters<ReturnType<typeof deviceAuthFor>>[0]) => { requireBound(req); }];
  app.post<{ Body: { requestId: string; kind: Kind; contentId: number; durationSeconds?: number; inviteCode?: string } }>('/device/consumer-test-access', {
    preValidation: auth, schema: { body: { type: 'object', additionalProperties: false,
      required: ['requestId', 'kind', 'contentId'], properties: {
        requestId: { type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$' },
        kind: { enum: ['online', 'character'] }, contentId: { type: 'integer', minimum: 1 },
        inviteCode: inviteCodeField,
        durationSeconds: { type: 'integer', minimum: 1, maximum: MAX_CHARACTER_SECONDS },
      } } },
  }, async (req, reply) => {
    if (req.body.kind === 'character') requireCharacterInvite(ctx, req.device!.id, req.body.inviteCode);
    const result = await startTest(ctx, req.device!.id, req.body);
    writeAudit(ctx.db, { action: 'consumer.test.access', targetType: 'consumer_test_access',
      targetId: result.access.id, detail: { deviceId: req.device!.id, kind: req.body.kind }, ip: req.ip, now: ctx.now() });
    return reply.code(201).send(result);
  });
  for (const action of ['ready', 'heartbeat', 'end'] as const) {
    app.post<{ Params: { id: number }; Body: { reason: 'completed' | 'user_stop' | 'system_error' } }>(
      `/device/consumer-test-access/:id/${action}`, { preValidation: auth, schema: {
        params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } },
        ...(action === 'end' ? { body: { type: 'object', additionalProperties: false, required: ['reason'],
          properties: { reason: { enum: ['completed', 'user_stop', 'system_error'] } } } } : {}),
      } }, async req => {
        let row = testFor(ctx, req.params.id, req.device!.id);
        tickTest(ctx, row);
        row = testFor(ctx, row.id, req.device!.id);
        if (action === 'ready' && row.state === 'connecting' && row.kind === 'character') {
          if (row.duration_seconds === null) throw new Error('角色体验缺少时长');
          const startedAt = ctx.now();
          ctx.db.prepare("UPDATE consumer_test_access SET state='active',started_at=?,deadline_at=?,last_heartbeat_at=? WHERE id=?")
            .run(startedAt, startedAt + row.duration_seconds * 1000, startedAt, row.id);
        }
        if (action === 'heartbeat' && row.state === 'active')
          ctx.db.prepare('UPDATE consumer_test_access SET last_heartbeat_at=? WHERE id=?').run(ctx.now(), row.id);
        if (action === 'end') {
          if (req.body.reason === 'completed' && (row.deadline_at === null || ctx.now() < row.deadline_at))
            throw new HttpError(409, 'SESSION_NOT_FINISHED', '体验尚未到期');
          endTest(ctx, row, req.body.reason);
        }
        return { access: testView(ctx, testFor(ctx, row.id, req.device!.id)) };
      });
  }
  app.get<{ Querystring: { page: number; pageSize: number } }>('/admin/consumer-test-access', {
    preValidation: requireAccount('admin'), schema: { querystring: { type: 'object', additionalProperties: false, properties: {
      page: { type: 'integer', minimum: 1, default: 1 }, pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
    } } },
  }, async req => {
    const { page, pageSize } = req.query;
    return { items: ctx.db.prepare<TestAccess>('SELECT * FROM consumer_test_access ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(pageSize, (page - 1) * pageSize).map(row => ({ ...testView(ctx, row), title: row.title_snapshot, deviceId: row.device_id })),
      total: ctx.db.prepare<{ n: number }>('SELECT count(*) n FROM consumer_test_access').get()!.n, page, pageSize };
  });
}
