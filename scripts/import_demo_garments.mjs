import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const local = args.includes('--local');
const apply = args.includes('--apply');
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, '..');
const { DEMO_GARMENTS, DEMO_MERCHANT_ID } = await import(pathToFileURL(
  local ? path.join(root, 'apps/device/src/demoGarments.js') : path.join(scriptDir, 'demoGarments.js'),
).href);
const appDir = local ? path.join(root, 'apps/server') : '/opt/shanshang/current/server';
const assets = local ? path.join(root, 'apps/device/src/assets/demo-home') : path.join(scriptDir, 'images');
const fromApp = (file) => import(pathToFileURL(path.join(appDir, file)).href);
const [{ default: Database }, { loadConfig }, { createSession, revokeSession, SESSION_COOKIE }, { createLocalStorage },
  { retryXmaxUpload, deviceGarments }, { getPointsConfig }] = await Promise.all([
  fromApp('node_modules/better-sqlite3/lib/index.js'), fromApp('src/config.js'), fromApp('src/lib/session.js'),
  fromApp('src/lib/storage.js'), fromApp('src/lib/garments.js'), fromApp('src/lib/points.js'),
]);
const config = loadConfig(local ? {
  DATA_DIR: path.join(root, 'logs/preview-data'), DB_FILE: path.join(root, 'logs/preview-data/preview.db'), PORT: '18300',
} : process.env);
const db = new Database(config.dbFile);
const username = local ? 'preview_shop' : 'demo';
const merchant = db.prepare(`SELECT a.id,a.status,m.balance_milli,m.slot_quota FROM account a
  JOIN merchant m ON m.account_id=a.id WHERE a.username=? AND a.role='merchant'`).get(username);
if (!merchant || merchant.id !== DEMO_MERCHANT_ID || merchant.status !== 'approved') {
  throw new Error('演示商家不存在、未通过审核或 ID 与本次素材清单不一致');
}
const admin = db.prepare("SELECT id FROM account WHERE role='admin' AND status!='disabled' ORDER BY id LIMIT 1").get();
if (!admin) throw new Error('未找到可用管理员');
const storage = createLocalStorage(path.join(config.dataDir, 'media'));
const hash = (data) => createHash('sha256').update(data).digest('hex');
const find = db.prepare('SELECT * FROM garment WHERE merchant_id=? AND title=? AND deleted_at IS NULL');
const pending = [];
for (const sample of DEMO_GARMENTS) {
  const file = path.join(assets, `${sample.key}.jpg`);
  const bytes = fs.readFileSync(file);
  const row = find.get(merchant.id, sample.title);
  if (row && hash(await storage.read(row.image_key)) !== hash(bytes)) {
    throw new Error(`已有同名服饰与本次图片不一致：${sample.title}`);
  }
  if (!row) pending.push(sample.title);
}
const used = db.prepare('SELECT COUNT(*) FROM garment WHERE merchant_id=? AND deleted_at IS NULL').pluck().get(merchant.id);
if (used + pending.length > merchant.slot_quota) throw new Error('剩余格位不足，未开始导入');
console.log(JSON.stringify({ mode: apply ? 'apply' : 'plan', username, merchantId: merchant.id,
  existing: used, quota: merchant.slot_quota, toUpload: pending.length, balance: merchant.balance_milli / 1000,
  hideThreshold: getPointsConfig(db).hideThreshold, xmaxConfigured: Boolean(config.xmax.apiKey) }));
if (!apply) {
  db.close();
  process.exit(0);
}

const backupDir = path.join(config.dataDir, 'backups');
fs.mkdirSync(backupDir, { recursive: true });
const backup = path.join(backupDir, `before-demo-garments-${Date.now()}.db`);
await db.backup(backup);
console.log(`Backup: ${backup}`);
const merchantToken = createSession(db, merchant.id, { ttlMs: 300_000, now: Date.now });
const adminToken = createSession(db, admin.id, { ttlMs: 300_000, now: Date.now });
const api = `http://127.0.0.1:${config.port}/api/`;
async function post(endpoint, token, form) {
  const response = await fetch(api + endpoint, {
    method: 'POST', headers: { Cookie: `${SESSION_COOKIE}=${token}`,
      ...(form ? {} : { 'Content-Type': 'application/json' }) },
    body: form || '{}', signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok) throw new Error(`${endpoint}: ${response.status} ${(await response.text()).slice(0, 200)}`);
}
const results = [];
try {
  for (const sample of DEMO_GARMENTS) {
    let row = find.get(merchant.id, sample.title);
    if (!row) {
      const dictId = (kind, name) => {
        const id = db.prepare('SELECT id FROM dict_item WHERE kind=? AND name=? AND enabled=1').pluck().get(kind, name);
        if (!id) throw new Error(`缺少字典项：${kind}/${name}`);
        return id;
      };
      const form = new FormData();
      for (const [key, value] of Object.entries({
        title: sample.title, gender: sample.gender, setType: sample.setType,
        categoryId: dictId('category', sample.category), colorId: dictId('color', sample.color),
        sceneIds: '', discountText: '', shopLocation: '',
      })) form.append(key, String(value));
      form.append('image', new Blob([fs.readFileSync(path.join(assets, `${sample.key}.jpg`))],
        { type: 'image/jpeg' }), `${sample.key}.jpg`);
      await post('merchant/garments', merchantToken, form);
      row = find.get(merchant.id, sample.title);
      if (!row) throw new Error('上传后未找到服饰记录');
    }
    if (row.status !== 'ready') await post(`admin/garments/${row.id}/approve`, adminToken);
    row = find.get(merchant.id, sample.title);
    if (!local && !row.xmax_url) {
      await retryXmaxUpload({ db, config, storage, fetchImpl: fetch, now: Date.now }, row,
        { warn: ({ code }, message) => console.warn(message, code) });
      row = find.get(merchant.id, sample.title);
    }
    const image = fs.readFileSync(path.join(assets, `${sample.key}.jpg`));
    if (hash(await storage.read(row.image_key)) !== hash(image)) throw new Error('入库图片与源图不一致');
    const result = { id: row.id, title: row.title, status: row.status, xmaxReady: Boolean(row.xmax_url),
      sourceSha256: hash(image) };
    results.push(result);
    console.log(JSON.stringify(result));
  }
  const visible = deviceGarments(db, Date.now());
  console.log(JSON.stringify({ imported: results.length, xmaxReady: results.filter((r) => r.xmaxReady).length,
    deviceVisible: results.filter((r) => visible.some((g) => g.id === r.id)).length,
    balance: db.prepare('SELECT balance_milli FROM merchant WHERE account_id=?').pluck().get(merchant.id) / 1000 }));
  if (!local && results.some((result) => !result.xmaxReady)) throw new Error('部分服饰尚未转存 Xmax，不能报告全部就绪');
} finally {
  revokeSession(db, merchantToken);
  revokeSession(db, adminToken);
  db.close();
}
