import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { migrate } from '../src/db.js';
import { pairGarmentFiles } from '../../admin/src/components/garments/pairFiles.ts';
import * as matching from '../../admin/src/components/garments/pairFiles.ts';

test('双图按完整文件名编号配对，单侧图片共用，重名不配对', () => {
  const file = name => new File(['image'], name);
  const a = file('001.JPG'), b = file('002.png');
  const result = pairGarmentFiles([a, b, file('003.jpg'), file('003.png'), file('readme.txt')],
    [file('002.webp'), file('001.png'), file('003.jpg'), file('004.jpg')]);
  assert.deepEqual(result.pairs.map(pair => [pair.display.name, pair.reference?.name]),
    [['001.JPG', '001.png'], ['002.png', '002.webp'], ['004.jpg', undefined]]);
  assert.equal(result.issues.length, 2);
  assert.equal(pairGarmentFiles([file('1.jpg')], [file('01.jpg')]).pairs.length, 2, '不同编号各自建款，不猜测配对');
  assert.equal(pairGarmentFiles([new File([], '001.jpg')], [file('001.png')]).pairs.length, 1);
  assert.equal(pairGarmentFiles([file('A.jpg'), file('a.png')], [file('a.jpg')]).pairs.length, 0);
});

test('识别图文件夹按完整款式名匹配，重名、无对应款式和无效图片不会误替换', () => {
  assert.equal(typeof matching.matchReferenceFiles, 'function');
  const file = name => new File(['image'], name);
  const result = matching.matchReferenceFiles(
    [{ id: 1, title: '001' }, { id: 2, title: '002' }, { id: 3, title: '重复' }, { id: 4, title: '重复' }],
    [file('001.JPG'), file('002.png'), file('002.jpg'), file('重复.jpg'), file('未知.jpg'), file('readme.txt')],
  );
  assert.deepEqual(result.pairs.map(pair => [pair.id, pair.file.name]), [[1, '001.JPG']]);
  assert.equal(result.issues.length, 4);
  assert.equal(matching.matchReferenceFiles([{ id: 1, title: '01' }], [file('1.jpg')]).pairs.length, 0);
});

test('空标签迁移保留已有服饰、快照、热门排序、流水和外键约束，重复迁移无变化', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    db.exec('CREATE TABLE schema_migration (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
    const dir = new URL('../src/migrations/', import.meta.url);
    for (const name of fs.readdirSync(dir).filter(name => name.endsWith('.sql') && name < '018').sort()) {
      db.exec(fs.readFileSync(new URL(name, dir), 'utf8'));
      db.prepare('INSERT INTO schema_migration VALUES (?,0)').run(name);
    }
    db.exec(`INSERT INTO account(id,role,username,password_hash,status,created_at,updated_at)
      VALUES(1,'merchant','test','test','approved',1,1);
      INSERT INTO garment(id,merchant_id,title,gender,set_type,category_id,color_id,image_key,status,available_at,created_at,updated_at)
      VALUES(1,1,'测试服饰','female','single',1,19,'test.jpg','ready',1,1,1);
      INSERT INTO hot_override(garment_id,pin_order,updated_at) VALUES(1,2,1);
      INSERT INTO snapshot(id,token,code,garment_id,merchant_id,created_at,expires_at) VALUES(1,'token','123456',1,1,1,2);
      INSERT INTO point_ledger(merchant_id,type,amount_milli,balance_after_milli,garment_id,created_at)
      VALUES(1,'TRYON_CONSUME',-1000,0,1,1);`);
    const tables = ['garment', 'hot_override', 'snapshot', 'point_ledger'];
    const before = tables.map(table => db.prepare(`SELECT * FROM ${table}`).all());
    migrate(db);
    migrate(db);
    assert.deepEqual(tables.map(table => db.prepare(`SELECT * FROM ${table}`).all().map(row => {
      const { advance_review_requested_at, suit_price_fen, top_price_fen, bottom_price_fen, confirm_mode, train_mode, confirmed_at, occurred_at, ...original } = row;
      if (table === 'garment') {
        assert.equal(advance_review_requested_at, null);
        assert.deepEqual([confirm_mode, train_mode, confirmed_at], ['auto', 'standard', null]);
      }
      if (table === 'point_ledger') assert.equal(occurred_at, null);
      if (table === 'garment') assert.deepEqual([suit_price_fen, top_price_fen, bottom_price_fen], [null, null, null]);
      return original;
    })), before);
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
    db.exec('UPDATE garment SET set_type=NULL,category_id=NULL,color_id=NULL WHERE id=1');
    assert.throws(() => db.exec('UPDATE garment SET category_id=999999 WHERE id=1'), /FOREIGN KEY/);
    assert.throws(() => db.exec("UPDATE garment SET set_type='bad' WHERE id=1"), /CHECK/);
  } finally { db.close(); }
});
