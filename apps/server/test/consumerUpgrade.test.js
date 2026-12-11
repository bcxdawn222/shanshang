import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { consumerFixture } from './consumerFixture.js';
import { migrate } from '../src/db.js';
test('真实012结构升级013，保留角色图片、分配与已付旧单，重复迁移无变化', async t => {
  const f = await consumerFixture(t);
  await f.paid('character');
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    db.exec('CREATE TABLE schema_migration(name TEXT PRIMARY KEY,applied_at INTEGER NOT NULL)');
    const directory = new URL('../src/migrations/', import.meta.url);
    for (const name of fs.readdirSync(directory).filter(n => n.endsWith('.sql') && n < '013').sort()) {
      db.transaction(() => {
        db.exec(fs.readFileSync(new URL(name,directory),'utf8'));
        db.prepare('INSERT INTO schema_migration VALUES(?,0)').run(name);
      })();
    }
    const tables = ['account','merchant','device','online_style','character_asset','device_content','consumer_order'];
    for (const table of tables) {
      const columns = db.pragma(`table_info(${table})`).map(c => c.name);
      const insert = db.prepare(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(()=>'?').join(',')})`);
      for (const row of f.h.db.prepare(`SELECT * FROM ${table}`).all()) insert.run(...columns.map(c=>row[c]));
    }
    assert.throws(()=>db.prepare(`INSERT INTO character_asset(title,category,source_note,created_at,updated_at)
      VALUES('新风格','game','授权',0,0)`).run(), /CHECK/);
    const oldColumns = tables.map(table => db.pragma(`table_info(${table})`).map(c => c.name));
    const before = tables.map(table=>db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
    migrate(db); migrate(db);
    for (const [i,table] of tables.entries())
      assert.deepEqual(db.prepare(`SELECT ${oldColumns[i].join(',')} FROM ${table} ORDER BY rowid`).all(), before[i], table);
    assert.deepEqual(db.prepare('SELECT last_seen_ip,rt_epoch,hw_hash FROM device').get(),
      { last_seen_ip: null, rt_epoch: 0, hw_hash: null });
    db.prepare(`INSERT INTO character_asset(title,category,source_note,created_at,updated_at)
      VALUES('新风格','game','授权',0,0)`).run();
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
  } finally { db.close(); }
});
