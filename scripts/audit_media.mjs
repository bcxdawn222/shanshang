import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

function auditMedia(db, root, now) {
  const references = db.transaction(() => db.prepare(`
    SELECT 'garment' AS source, CAST(id AS TEXT) AS id, image_key AS key, NULL AS expectedBytes
      FROM garment WHERE deleted_at IS NULL
    UNION ALL SELECT 'ad_asset', CAST(id AS TEXT), storage_key, size_bytes FROM ad_asset
    UNION ALL SELECT 'drama', CAST(id AS TEXT), poster_key, NULL FROM drama
    UNION ALL SELECT 'snapshot', CAST(id AS TEXT), image_key, NULL FROM snapshot
      WHERE image_key IS NOT NULL AND purged_at IS NULL AND expires_at > ?
    UNION ALL SELECT 'setting', key, substr(value,7), NULL FROM setting WHERE value LIKE 'media/%'
  `).all(now))();
  const canonicalRoot = fs.realpathSync(root);
  const groups = Object.fromEntries(['garment', 'ad_asset', 'drama', 'snapshot', 'setting']
    .map(source => [source, { references: 0, present: 0, bytes: 0 }]));
  const issues = [];
  const referenced = new Set();
  for (const reference of references) {
    const group = groups[reference.source];
    group.references += 1;
    const target = path.resolve(canonicalRoot, reference.key);
    if (!target.startsWith(canonicalRoot + path.sep)) {
      issues.push({ source: reference.source, id: reference.id, reason: 'outside_media_root' });
      continue;
    }
    referenced.add(target);
    try {
      const actual = fs.realpathSync(target);
      if (!actual.startsWith(canonicalRoot + path.sep)) {
        issues.push({ source: reference.source, id: reference.id, reason: 'symlink_outside_media_root' });
        continue;
      }
      const info = fs.statSync(target);
      if (!info.isFile() || info.size === 0) {
        issues.push({ source: reference.source, id: reference.id, reason: info.isFile() ? 'empty' : 'not_file' });
        continue;
      }
      fs.accessSync(target, fs.constants.R_OK);
      group.present += 1;
      group.bytes += info.size;
      if (reference.expectedBytes !== null && reference.expectedBytes !== info.size) {
        issues.push({ source: reference.source, id: reference.id, reason: 'size_mismatch',
          expectedBytes: reference.expectedBytes, actualBytes: info.size });
      }
    } catch (error) {
      if (!['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) throw error;
      issues.push({ source: reference.source, id: reference.id, reason: error.code });
    }
  }
  const inventory = { files: 0, bytes: 0, symlinks: 0, withoutSelectedReference: 0 };
  function scan(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) inventory.symlinks += 1;
      else if (entry.isDirectory()) scan(full);
      else if (entry.isFile()) {
        inventory.files += 1;
        inventory.bytes += fs.statSync(full).size;
        if (!referenced.has(full)) inventory.withoutSelectedReference += 1;
      }
    }
  }
  scan(canonicalRoot);
  const excluded = db.prepare(`SELECT COUNT(*) AS snapshotsExpiredOrPurged FROM snapshot
    WHERE image_key IS NOT NULL AND (purged_at IS NOT NULL OR expires_at <= ?)`).get(now);
  return { checkedAt: new Date(now).toISOString(), groups, inventory, excluded, issues, passed: issues.length === 0,
    scope: '只读核对当前本地媒体引用、可读性与广告大小；不读取图片内容、不访问外链、不验证备份恢复或并发一致快照' };
}

if (process.argv.includes('--self-test')) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shanshang-media-audit-'));
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE garment(id INTEGER, image_key TEXT, deleted_at INTEGER);
      CREATE TABLE ad_asset(id INTEGER, storage_key TEXT, size_bytes INTEGER);
      CREATE TABLE drama(id INTEGER, poster_key TEXT);
      CREATE TABLE snapshot(id INTEGER, image_key TEXT, purged_at INTEGER, expires_at INTEGER);
      CREATE TABLE setting(key TEXT, value TEXT);`);
    fs.mkdirSync(path.join(root, 'garments'));
    fs.writeFileSync(path.join(root, 'garments/present.jpg'), Buffer.alloc(12));
    db.prepare('INSERT INTO garment VALUES (?,?,NULL)').run(1, 'garments/present.jpg');
    let report = auditMedia(db, root, 1000);
    assert.equal(report.passed, true);
    assert.equal(report.groups.garment.present, 1);
    db.prepare('INSERT INTO garment VALUES (?,?,NULL)').run(2, 'garments/missing.jpg');
    report = auditMedia(db, root, 1000);
    assert.equal(report.passed, false);
    assert.equal(report.issues[0].reason, 'ENOENT');
    db.prepare('DELETE FROM garment WHERE id=2').run();
    fs.writeFileSync(path.join(root, 'garments/empty.jpg'), Buffer.alloc(0));
    db.prepare('INSERT INTO garment VALUES (?,?,NULL)').run(3, 'garments/empty.jpg');
    assert.equal(auditMedia(db, root, 1000).issues[0].reason, 'empty');
    db.prepare('DELETE FROM garment WHERE id=3').run();
    db.prepare('INSERT INTO ad_asset VALUES (?,?,?)').run(1, 'garments/present.jpg', 99);
    assert.equal(auditMedia(db, root, 1000).issues[0].reason, 'size_mismatch');
    db.prepare('DELETE FROM ad_asset').run();
    db.prepare('INSERT INTO snapshot VALUES (?,?,NULL,?)').run(1, 'snapshots/expired.jpg', 500);
    report = auditMedia(db, root, 1000);
    assert.equal(report.passed, true);
    assert.equal(report.excluded.snapshotsExpiredOrPurged, 1);
    db.prepare('INSERT INTO snapshot VALUES (?,?,NULL,?)').run(2, 'snapshots/active.jpg', 2000);
    assert.equal(auditMedia(db, root, 1000).issues[0].source, 'snapshot');
    db.prepare('DELETE FROM snapshot WHERE id=2').run();
    db.prepare('INSERT INTO setting VALUES (?,?)').run('logo_url', 'media/garments/present.jpg');
    assert.equal(auditMedia(db, root, 1000).groups.setting.present, 1);
    db.prepare('INSERT INTO setting VALUES (?,?)').run('bad_path', 'media/../outside.jpg');
    assert.equal(auditMedia(db, root, 1000).issues[0].reason, 'outside_media_root');
    console.log('PASS 8 media audit self-checks');
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
} else {
  const db = new Database('/var/lib/shanshang/shanshang.db', { readonly: true, fileMustExist: true });
  try {
    db.pragma('query_only = ON');
    console.log(JSON.stringify(auditMedia(db, '/var/lib/shanshang/media', Date.now())));
  } finally {
    db.close();
  }
}
