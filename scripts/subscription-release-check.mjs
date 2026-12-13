import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const [action, source, target, server, previousServer] = process.argv.slice(2);
if (!['backup', 'verify'].includes(action) || !source || !target || !server)
  throw new Error('参数：backup|verify 源数据库 目标数据库 服务端目录');
if (fs.existsSync(target)) throw new Error('目标数据库已存在，拒绝覆盖');
const { default: Database } = await import(pathToFileURL(path.join(server, 'node_modules/better-sqlite3/lib/index.js')).href);
const original = new Database(source, { readonly: true });
try {
  await original.backup(target);
  if (action === 'verify') {
    const { openDb, migrate } = await import(pathToFileURL(path.join(server, 'src/db.js')).href);
    const db = openDb(target);
    try {
      // 按列名排序后比较：018 重建列会改变列顺序，但值必须逐列一致
      const digest = rows => createHash('sha256').update(JSON.stringify(rows.map(row =>
        Object.fromEntries(Object.entries(row).sort(([a], [b]) => a.localeCompare(b)))))).digest('hex');
      for (const table of ['event', 'stat_daily', 'merchant', 'point_ledger', 'recharge_order', 'snapshot', 'garment', 'account', 'session', 'ad_asset']) {
        const before = original.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
        const after = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
        if (table === 'event' && !original.pragma('table_info(event)').some(column => column.name === 'view_key'))
          for (const row of after) delete row.view_key;
        if (table === 'garment' && !original.pragma('table_info(garment)').some(column => column.name === 'size_chart_id'))
          for (const row of after) delete row.size_chart_id;
        if (table === 'garment' && !original.pragma('table_info(garment)').some(column => column.name === 'tryon_reference_key'))
          for (const row of after) delete row.tryon_reference_key;
        if (table === 'garment' && !original.pragma('table_info(garment)').some(column => column.name === 'advance_review_requested_at')) {
          for (const row of after) {
            assert.equal(row.advance_review_requested_at, null);
            delete row.advance_review_requested_at;
          }
        }
        if (table === 'garment') {
          const columns = original.pragma('table_info(garment)').map(column => column.name);
          for (const [field, expected] of [['confirm_mode', 'auto'], ['train_mode', 'standard'], ['confirmed_at', null]]) {
            if (columns.includes(field)) continue;
            for (const row of after) {
              assert.equal(row[field], expected, `历史服饰新增列默认值不符：${field}`);
              delete row[field];
            }
          }
          for (const field of ['suit_price_fen', 'top_price_fen', 'bottom_price_fen']) {
            if (columns.includes(field)) continue;
            for (const row of after) {
              assert.equal(row[field], null, `历史服饰新增价格必须为空：${field}`);
              delete row[field];
            }
          }
        }
        if (table === 'merchant' && !original.pragma('table_info(merchant)').some(column => column.name === 'ui_mode')) {
          for (const row of after) {
            assert.equal(row.ui_mode, 'domestic');
            delete row.ui_mode;
          }
        }
        if (table === 'point_ledger' && !original.pragma('table_info(point_ledger)').some(column => column.name === 'occurred_at')) {
          for (const row of after) {
            assert.equal(row.occurred_at, null);
            delete row.occurred_at;
          }
        }
        if (table === 'ad_asset' && !original.pragma('table_info(ad_asset)').some(column => column.name === 'source_url')) {
          for (const row of after) {
            assert.equal(row.source_url, null, '历史上传素材外链地址必须为空');
            delete row.source_url;
          }
        }
        if (table === 'snapshot' && !original.pragma('table_info(snapshot)').some(column => column.name === 'first_scanned_at')) {
          for (const row of after) {
            assert.equal(row.first_scanned_at, null);
            delete row.first_scanned_at;
          }
        }
        if (table === 'recharge_order') {
          const columns = original.pragma('table_info(recharge_order)').map(column => column.name);
          for (const [field, expected] of [['provider', 'wechat'], ['currency', 'CNY'], ['checkout_url', null]]) {
            if (columns.includes(field)) continue;
            for (const row of after) {
              assert.equal(row[field], expected, `历史充值单新增列默认值不符：${field}`);
              delete row[field];
            }
          }
          if (!columns.includes('stale_attempts')) {
            for (const row of after) {
              assert.equal(row.stale_attempts, 0);
              delete row.stale_attempts;
            }
          }
          if (!columns.includes('last_reconcile_at')) {
            for (const row of after) {
              assert.equal(row.last_reconcile_at, null);
              delete row.last_reconcile_at;
            }
          }
        }
        assert.equal(digest(after), digest(before), `迁移改变历史表：${table}`);
        console.log(`PASS 历史保留 ${table}: ${before.length} 行`);
      }
      const since = db.prepare("SELECT value FROM setting WHERE key='garment_impression_since'").get();
      assert.ok(since);
      migrate(db);
      assert.deepEqual(db.prepare("SELECT value FROM setting WHERE key='garment_impression_since'").get(), since);
      assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
      assert.deepEqual(db.pragma('foreign_key_check'), []);
      for (const table of ['consumer_order', 'consumer_refund', 'character_session', 'consumer_event',
        'character_asset', 'device_content', 'consumer_test_access', 'device_performance', 'character_recording',
        'character_floating_ad']) {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) continue;
        const existed = original.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
        const before = existed ? original.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() : [];
        const after = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
        if (table === 'character_recording') {
          const columns = existed ? original.pragma('table_info(character_recording)').map(column => column.name) : [];
          if (existed && !columns.includes('source_storage_key')) {
            for (const row of after) {
              assert.equal(row.source_storage_key, null, '历史录像没有原件，不得伪造原件地址');
              delete row.source_storage_key;
            }
          }
          if (existed && !columns.includes('duration_seconds')) {
            for (const row of after) {
              assert.equal(row.duration_seconds, 20, '历史录像默认时长必须为20秒');
              delete row.duration_seconds;
            }
          }
        }
        if (table === 'consumer_test_access' && existed
          && !original.pragma('table_info(consumer_test_access)').some(column => column.name === 'duration_seconds')) {
          for (const row of after) {
            assert.equal(row.duration_seconds, row.kind === 'character' ? 20 : null,
              '历史体验记录角色默认20秒，线上款式为空');
            delete row.duration_seconds;
          }
        }
        assert.equal(digest(after), digest(before), `消费者记录必须保留：${table}`);
      }
      const sql = original.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='event'").get().sql;
      const legacy = new Database(':memory:');
      try {
        legacy.exec('CREATE TABLE device(id INTEGER PRIMARY KEY)');
        legacy.exec(sql);
        const oldFields = original.pragma('table_info(event)').map(row => row.name);
        const sample = db.prepare('SELECT * FROM event ORDER BY id LIMIT 1').get();
        if (sample) {
          legacy.prepare('INSERT INTO device(id) VALUES(?)').run(sample.device_id);
          legacy.prepare(`INSERT INTO event(${oldFields.join(',')}) VALUES(${oldFields.map(() => '?').join(',')})`)
            .run(...oldFields.map(field => sample[field]));
        }
        console.log('PASS 旧字段结构可读取迁移后历史行；回退不恢复旧库');
      } finally { legacy.close(); }
      console.log('PASS 升级预演、完整性、外键检查及重复迁移');
      if (previousServer) {
        const { queryStats, ingestEvents } = await import(pathToFileURL(path.join(previousServer, 'src/lib/stats.js')).href);
        assert.deepEqual(queryStats(db, { from: '2026-01-01', to: '2026-11-05', withMerchants: true }),
          queryStats(original, { from: '2026-01-01', to: '2026-11-05', withMerchants: true }));
        const old = original.prepare('SELECT * FROM event ORDER BY id LIMIT 1').get();
        if (old) assert.deepEqual(ingestEvents(db, { deviceId: old.device_id, sessionId: old.session_id,
          events: [{ seq: old.seq, type: old.type, ts: old.ts }], now: Date.now() }),
        { accepted: 0, duplicates: 1, skipped: 0 });
        console.log('PASS 原应用统计模块读取升级库结果一致，原上报去重可运行');
      }
      const { buildApp } = await import(pathToFileURL(path.join(server, 'src/app.js')).href);
      const { loadConfig } = await import(pathToFileURL(path.join(server, 'src/config.js')).href);
      if (previousServer) {
        const { buildApp: oldBuild } = await import(pathToFileURL(path.join(previousServer, 'src/app.js')).href);
        const { loadConfig: oldConfig } = await import(pathToFileURL(path.join(previousServer, 'src/config.js')).href);
        const oldApp = await oldBuild({ config: oldConfig({ DATA_DIR: path.dirname(target) }), db,
          fetchImpl: async () => { throw new Error('回退预演禁止访问外部服务'); } });
        try {
          for (const url of ['/api/health', '/api/dicts'])
            assert.equal((await oldApp.inject({ url })).statusCode, 200, `旧应用升级库读取 ${url}`);
          console.log('PASS 原应用可在升级副本库组装并提供健康/字典接口，未恢复旧库');
        } finally { await oldApp.close(); }
      }
      const app = await buildApp({
        config: loadConfig({ DATA_DIR: path.dirname(target) }), db,
        fetchImpl: async () => { throw new Error('迁移预演禁止访问外部服务'); },
      });
      try {
        for (const [url, status] of [
          ['/api/health', 200], ['/api/dicts', 200], ['/api/device/consumer-catalog', 401],
          ['/api/admin/consumer-test-access', 401], ['/api/merchant/subscriptions', 401],
          ['/api/admin/character-ads', 401],
        ]) {
          const response = await app.inject({ method: 'GET', url });
          assert.equal(response.statusCode, status, `新后端路由 ${url}: ${response.body}`);
        }
        assert.equal((await app.inject({
          method: 'POST', url: '/api/merchant/garments/advance-review', payload: { ids: [1] },
        })).statusCode, 401);
        console.log('PASS 新布局后端组装及路由冒烟检查；使用副本数据库，禁止外部请求');
      } finally { await app.close(); }
    } finally { db.close(); }
  } else console.log('PASS 在线一致性备份已完成');
} finally { original.close(); }
