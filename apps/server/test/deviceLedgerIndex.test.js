import assert from 'node:assert/strict';
import { test } from 'node:test';
import { migrate, openDb } from '../src/db.js';

test('设备一小时用量查询按设备、类型和时间走账本索引', t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const query = db.prepare(`EXPLAIN QUERY PLAN SELECT COALESCE(SUM(duration_ms), 0) AS total
    FROM point_ledger WHERE device_id = ? AND type = 'TRYON_CONSUME' AND created_at >= ?`);
  const plan = query.all(1, Date.UTC(2026, 9, 30));
  assert.match(plan.map(row => row.detail).join('\n'), /USING INDEX idx_ledger_device_type_created .*device_id=\? AND type=\? AND created_at>\?/);
  migrate(db);
  assert.equal(db.prepare("SELECT COUNT(*) FROM schema_migration WHERE name='042_device_ledger_index.sql'").pluck().get(), 1);
});
