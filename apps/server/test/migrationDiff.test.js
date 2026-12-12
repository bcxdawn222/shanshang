import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const tool = fileURLToPath(new URL('../src/tools/migrationDiff.js', import.meta.url));

test('回滚检查只列出目标版本缺少的迁移，不执行 SQL 或改变数据库', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shanshang-migration-diff-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbFile = path.join(dir, 'fixture.db');
  const migrations = path.join(dir, 'migrations');
  fs.mkdirSync(migrations);
  const db = new Database(dbFile);
  db.exec(`CREATE TABLE schema_migration (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL);
    INSERT INTO schema_migration VALUES ('001_init.sql', 1), ('002_new.sql', 2), ('003_extra.sql', 3);`);
  db.close();
  const before = fs.readFileSync(dbFile);
  fs.writeFileSync(path.join(migrations, '001_init.sql'), 'ALTER TABLE schema_migration ADD COLUMN unexpected INTEGER;');
  fs.writeFileSync(path.join(migrations, '004_pending.sql'), 'DROP TABLE schema_migration;');
  const run = (file = dbFile, dir = migrations) => spawnSync(process.execPath, [tool, file, dir], { encoding: 'utf8', timeout: 5000 });
  const result = run();
  assert.equal(result.status, 2, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/), ['002_new.sql', '003_extra.sql']);
  for (const name of ['002_new.sql', '003_extra.sql']) fs.writeFileSync(path.join(migrations, name), '');
  const compatible = run();
  assert.equal(compatible.status, 0, compatible.stderr);
  assert.equal(compatible.stdout, '');
  assert.deepEqual(fs.readFileSync(dbFile), before);
  const missing = path.join(dir, 'missing.db');
  assert.equal(run(missing).status, 1);
  assert.equal(fs.existsSync(missing), false);
  assert.equal(run(dbFile, path.join(dir, 'missing')).status, 1);
});
