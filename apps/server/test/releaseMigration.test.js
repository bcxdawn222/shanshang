import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { openDb, migrate } from '../src/db.js';

test('发布预演保留历史服饰、广告、订单和录像，校验019至027新增结构、索引与默认值', () => {
  const server = fileURLToPath(new URL('../', import.meta.url));
  const root = path.resolve(server, '../..');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'release-migration-test-'));
  try {
    const source = path.join(directory, 'before.db');
    const db = new Database(source);
    try {
      db.exec('CREATE TABLE schema_migration(name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
      const migrations = path.join(server, 'src/migrations');
      for (const name of fs.readdirSync(migrations).filter(name => name.endsWith('.sql') && name < '019').sort()) {
        db.exec(fs.readFileSync(path.join(migrations, name), 'utf8'));
        db.prepare('INSERT INTO schema_migration VALUES (?,0)').run(name);
      }
      db.exec(`INSERT INTO account(id,role,username,password_hash,status,created_at,updated_at)
        VALUES(1,'merchant','release-test','test','approved',1,1);
        INSERT INTO garment(id,merchant_id,title,gender,image_key,status,available_at,created_at,updated_at)
        VALUES(1,1,'release-test','female','test.jpg','reviewing',999999,1,1);
        INSERT INTO ad_asset(id,type,name,storage_key,size_bytes,created_at)
        VALUES(1,'video','old-video','ads/old.mp4',1024,1);
        INSERT INTO device(id,code,secret_hash,status,created_at) VALUES(1,'TEST','test','bound',1);
        INSERT INTO consumer_order(order_no,device_id,request_id,kind,content_id,title_snapshot,duration_seconds,
          appid,mchid,created_at,expires_at,next_check_at)
        VALUES('SC0000000000000000000000000001',1,'req-1','character',1,'old-role',20,'app','mch',1,2,1);
        INSERT INTO consumer_test_access(id,device_id,request_id,kind,content_id,title_snapshot,state,
          created_at,prepare_deadline_at,last_heartbeat_at)
        VALUES(1,1,'test-char','character',1,'test','ended',1,2,1),
              (2,1,'test-online','online',1,'test-online','ended',1,2,1);
        INSERT INTO character_recording(id,device_id,test_access_id,token,storage_key,byte_size,created_at,expires_at)
          VALUES(1,1,1,'test-token','recordings/old.mp4',100,1,999999);`);
    } finally { db.close(); }
    const result = spawnSync(process.execPath, [
      path.join(root, 'scripts/subscription-release-check.mjs'), 'verify',
      source, path.join(directory, 'rehearsal.db'), server,
    ], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const upgraded = new Database(path.join(directory, 'rehearsal.db'), { readonly: true });
    try {
      assert.equal(upgraded.prepare('SELECT advance_review_requested_at FROM garment').get().advance_review_requested_at, null);
      assert.equal(upgraded.prepare('SELECT status FROM garment').get().status, 'reviewing');
      assert.equal(upgraded.prepare('SELECT available_at FROM garment').get().available_at, 999999);
      assert.deepEqual(upgraded.prepare('SELECT suit_price_fen,top_price_fen,bottom_price_fen FROM garment').get(),
        { suit_price_fen: null, top_price_fen: null, bottom_price_fen: null });
      assert.deepEqual(upgraded.prepare('SELECT storage_key,source_url FROM ad_asset').get(),
        { storage_key: 'ads/old.mp4', source_url: null });
      assert.equal(upgraded.prepare('SELECT duration_seconds FROM consumer_order').get().duration_seconds, 20);
      assert.deepEqual(upgraded.prepare('SELECT id,duration_seconds FROM consumer_test_access ORDER BY id').all(),
        [{ id: 1, duration_seconds: 20 }, { id: 2, duration_seconds: null }]);
      assert.deepEqual(upgraded.prepare('SELECT storage_key,source_storage_key,duration_seconds FROM character_recording').get(),
        { storage_key: 'recordings/old.mp4', source_storage_key: null, duration_seconds: 20 });
      assert.equal(upgraded.prepare('SELECT COUNT(*) FROM character_floating_ad').pluck().get(), 0);
      assert.equal(upgraded.prepare("SELECT COUNT(*) FROM schema_migration WHERE name='025_hot_indexes.sql'").pluck().get(), 1);
      assert.ok(upgraded.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_consumer_order_unused'").get());
      assert.equal(upgraded.prepare("SELECT COUNT(*) FROM schema_migration WHERE name='026_security_monitor.sql'").pluck().get(), 1);
      assert.deepEqual(upgraded.prepare('SELECT last_seen_ip,rt_epoch,hw_hash FROM device').get(),
        { last_seen_ip: null, rt_epoch: 0, hw_hash: null });
      assert.equal(upgraded.prepare("SELECT value FROM setting WHERE key='security_mode'").pluck().get(), 'observe');
      for (const table of ['security_event', 'ip_rule', 'rt_session_usage'])
        assert.ok(upgraded.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
      for (const table of ['agent_turn', 'agent_daily_usage'])
        assert.ok(upgraded.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
      for (const index of ['idx_agent_turn_device_time', 'idx_agent_turn_open', 'idx_agent_turn_retention'])
        assert.ok(upgraded.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(index));
    } finally { upgraded.close(); }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('语音迁移幂等，复合唯一约束、状态和非负计量CHECK生效', () => {
  const db = openDb(':memory:');
  try {
    migrate(db);
    db.exec("INSERT INTO device(id,code,secret_hash,status,created_at) VALUES(1,'AGENT','agent','bound',1)");
    const insert = db.prepare(`INSERT INTO agent_turn(turn_id,device_id,client_turn_id,input_kind,input_sha256,
      usage_date,state,page,generation,provider,created_at) VALUES(?,1,'test_turn','text',?,'2026-11-28',?,'home',0,'mock',1)`);
    insert.run('at_first', 'a'.repeat(64), 'running');
    assert.throws(() => insert.run('at_second', 'a'.repeat(64), 'done'), /UNIQUE/);
    assert.throws(() => db.prepare("UPDATE agent_turn SET state='x'").run(), /CHECK/);
    assert.throws(() => db.prepare('UPDATE agent_turn SET res_in_tokens=-1').run(), /CHECK/);
    assert.throws(() => db.prepare("UPDATE agent_turn SET input_sha256='short'").run(), /CHECK/);
    assert.throws(() => db.prepare("UPDATE agent_turn SET command_state='x'").run(), /CHECK/);
    db.prepare("INSERT INTO agent_daily_usage(usage_date,device_id,updated_at) VALUES('2026-11-28',0,1)").run();
    assert.throws(() => db.prepare("INSERT INTO agent_daily_usage(usage_date,device_id,updated_at) VALUES('2026-11-28',0,1)").run(), /UNIQUE/);
    assert.throws(() => db.prepare('UPDATE agent_daily_usage SET cost_micro=-1').run(), /CHECK/);
    assert.equal(db.prepare("SELECT count(*) n FROM schema_migration WHERE name='027_agent_usage.sql'").get().n, 1);
  } finally { db.close(); }
});

test('语音Nginx位置、SSE透传、安全头和既有大文件代理保持契约', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const source = fs.readFileSync(path.join(root, 'deploy/nginx/shanshang.conf'), 'utf8');
  const marker = 'location ^~ /sl/api/device/agent/ {';
  assert.ok(source.indexOf(marker) < source.indexOf('location ^~ /sl/api/ {'));
  const block = source.split(marker)[1].split('\n}')[0];
  for (const line of [
    'proxy_pass http://127.0.0.1:8300/api/device/agent/;', 'proxy_http_version 1.1;',
    'proxy_set_header Connection "";', 'proxy_set_header Host $host;',
    'proxy_set_header X-Real-IP $remote_addr;', 'proxy_set_header X-Forwarded-For $remote_addr;',
    'proxy_set_header X-Forwarded-Proto $scheme;', 'client_max_body_size 3m;', 'gzip off;',
    'proxy_buffering off;', 'proxy_request_buffering off;', 'proxy_read_timeout 90s;',
    'add_header Cache-Control "no-store" always;', 'add_header X-Accel-Buffering "no" always;',
    'add_header X-Content-Type-Options "nosniff" always;', 'add_header X-Frame-Options "DENY" always;',
    'add_header X-Download-Options "noopen" always;', 'add_header X-Permitted-Cross-Domain-Policies "none" always;',
    'add_header Referrer-Policy "no-referrer" always;',
  ]) assert.ok(block.includes(line), line);
  const general = source.split('location ^~ /sl/api/ {')[1].split('\n}')[0];
  assert.ok(general.includes('client_max_body_size 210m;'));
  assert.ok(general.includes('proxy_read_timeout 300s;'));
  const legacy = fs.readFileSync(path.join(root, 'deploy/nginx/legacy-forward.conf'), 'utf8');
  const forwarding = legacy.split('location ^~ /sl/api/ {')[1].split('\n}')[0];
  assert.ok(forwarding.includes('proxy_buffering off;'));
  assert.ok(forwarding.includes('proxy_request_buffering off;'));
  assert.ok(forwarding.includes('proxy_http_version 1.1;'));
});

test('安全迁移幂等且数据库拒绝含明文凭证的安全事件', () => {
  const db = openDb(':memory:');
  try {
    migrate(db);
    assert.equal(db.prepare("SELECT COUNT(*) FROM schema_migration WHERE name='026_security_monitor.sql'").pluck().get(), 1);
    const insert = db.prepare(`INSERT INTO security_event
      (bucket_at,first_at,last_at,level,signal,ip,path_group,action,note)
      VALUES(0,0,0,'S','rt.forged','192.0.2.1','E','logged',?)`);
    for (const secret of ['rt1.secret', 'Bearer secret', 'rtref1:secret']) assert.throws(() => insert.run(secret), /CHECK/);
    assert.throws(() => db.prepare("INSERT INTO ip_rule(cidr,kind,source,created_at,updated_at) VALUES('192.0.2.1/32','block','auto',0,0)").run(), /CHECK/);
  } finally { db.close(); }
});

test('Nginx旧包重定向和IP管理入口HTTPS限制配置保持契约', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const downloads = fs.readFileSync(path.join(root, 'deploy/nginx/shanshang.conf'), 'utf8');
  for (const version of ['1.0.3', '1.0.4', '1.0.7', '1.0.8', '1.0.9', '1.0.10']) {
    const location = downloads.split(`location = /mc/download/MagicMirrorDual-Setup-${version}.exe {`)[1]?.split('}')[0];
    assert.ok(location, version);
    assert.match(location, /return 302 \/mc\/download\/MagicMirrorDual-Setup-1\.0\.11\.exe;/);
    assert.equal(location.includes('alias '), false);
  }
  // 对外文件名与自动更新文件名指向同一安装包，自动更新地址不得移除。
  for (const name of ['MagicMirrorDual-Setup-1.0.11.exe', 'ntylxxgc-Setup-1.0.11.exe']) {
    const location = downloads.split(`location = /mc/download/${name} {`)[1]?.split('}')[0];
    assert.ok(location, name);
    assert.match(location, /alias \/opt\/shanshang\/downloads\/current\/MagicMirrorDual-Setup-1\.0\.11\.exe;/);
    assert.ok(location.includes(`filename="${name}"`), name);
  }
  const dedicated = fs.readFileSync(path.join(root, 'deploy/nginx/dedicated-https.conf'), 'utf8');
  const ipServer = dedicated.split('server_name @TARGET_IP@;')[1]?.split('server {')[0];
  assert.ok(ipServer);
  for (const route of ['auth/', 'admin/', 'merchant/', 'debug-bypass']) {
    const location = ipServer.split(`location ^~ /sl/api/${route} {`)[1]?.split('\n    }')[0];
    assert.ok(location, route);
    assert.ok(location.includes('return 403 \'{"error":{"code":"FORBIDDEN","message":"请使用 HTTPS 域名访问"}}\';'));
  }
  assert.ok(ipServer.includes('include /etc/nginx/shanshang-locations.conf;'));
  assert.equal(ipServer.includes('location ^~ /sl/api/device/'), false);
});
