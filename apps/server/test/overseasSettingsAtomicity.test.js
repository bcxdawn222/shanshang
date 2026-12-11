import assert from 'node:assert/strict';
import { test } from 'node:test';
import { overseasFixture } from './overseasHarness.js';

function snapshot(h) {
  return Object.fromEntries(['setting', 'merchant', 'audit_log']
    .map(table => [table, h.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
}

test('切换商家版别时响应配置读取失败，不保留版别或审计修改', async t => {
  const h = await overseasFixture(t);
  h.db.prepare("UPDATE setting SET value='NaN' WHERE key='low_points_warn_threshold'").run();
  const before = snapshot(h);
  const response = await h.inject('PUT', `/api/admin/merchants/${h.merchant.id}/ui-mode`, { uiMode: 'overseas' }, h.admin);
  assert.equal(response.statusCode, 500, response.body);
  assert.equal(response.json().error.code, 'CONFIG_INVALID');
  assert.deepEqual(snapshot(h), before);
  h.db.prepare("UPDATE setting SET value='350' WHERE key='low_points_warn_threshold'").run();
  const retry = await h.inject('PUT', `/api/admin/merchants/${h.merchant.id}/ui-mode`, { uiMode: 'overseas' }, h.admin);
  assert.equal(retry.statusCode, 200, retry.body);
  assert.equal(retry.json().effectiveUiMode, 'overseas');
  assert.equal(h.db.prepare("SELECT count(*) FROM audit_log WHERE action='merchant.ui_mode'").pluck().get(), 1);
});

test('海外设置写入后响应检查失败，全部设置和审计一同回滚', async t => {
  const h = await overseasFixture(t);
  h.db.exec(`CREATE TEMP TRIGGER corrupt_after_setting AFTER UPDATE OF value ON setting
    WHEN NEW.key='low_points_warn_threshold' BEGIN
    UPDATE setting SET value='invalid' WHERE key='garment_confirm_mode'; END`);
  const before = snapshot(h);
  const response = await h.putSettings({ lowPointsWarnThreshold: 500 });
  assert.equal(response.statusCode, 500, response.body);
  assert.equal(response.json().error.code, 'CONFIG_INVALID');
  assert.deepEqual(snapshot(h), before);
  h.db.exec('DROP TRIGGER corrupt_after_setting');
  const retry = await h.putSettings({ lowPointsWarnThreshold: 500 });
  assert.equal(retry.statusCode, 200, retry.body);
  assert.equal(retry.json().lowPointsWarnThreshold, 500);
});
