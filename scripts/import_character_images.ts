import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

interface Entry {
  title: string; category: string; file: string; sha256: string; source: string; sort: number;
}
interface Asset {
  id: number; title: string; category: string; image_path: string | null; xmax_url: string | null;
  enabled: number; source_note: string;
}
interface Device { id: number; code: string }
const directory = path.dirname(fileURLToPath(import.meta.url));
const release = fs.realpathSync('/opt/shanshang/current');
const fromApp = (name: string) => import(pathToFileURL(path.join(release, 'server', name)).href);
const [{ default: Database }, { loadConfig }, { createSession, revokeSession, SESSION_COOKIE }] =
  await Promise.all([fromApp('node_modules/better-sqlite3/lib/index.js'),
    fromApp('src/config.js'), fromApp('src/lib/session.js')]);
const config = loadConfig();
const merchant = process.argv[2];
const apply = process.argv.includes('--apply');
const db = new Database(config.dbFile, { fileMustExist: true });
const account = db.prepare(`SELECT id,status FROM account WHERE username=? AND role='merchant'`).get(merchant);
if (!account || account.status !== 'approved') throw Error('指定商户不存在或未审核');
const devices: Device[] = db.prepare(`SELECT id,code FROM device WHERE merchant_id=? AND status='bound'`).all(account.id);
if (!devices.length) throw Error('没有绑定该商户的设备');
const raw: unknown = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
function isEntry(value: unknown): value is Entry {
  if (!value || typeof value !== 'object') return false;
  return 'title' in value && typeof value.title === 'string' &&
    'category' in value && typeof value.category === 'string' &&
    ['anime', 'cartoon', 'future', 'game', 'martial'].includes(value.category) &&
    'file' in value && typeof value.file === 'string' && /^images\/\d{3}\.png$/.test(value.file) &&
    'sha256' in value && typeof value.sha256 === 'string' && /^[a-f0-9]{64}$/.test(value.sha256) &&
    'source' in value && typeof value.source === 'string' &&
    'sort' in value && typeof value.sort === 'number' && Number.isSafeInteger(value.sort);
}
if (!Array.isArray(raw) || !raw.length || !raw.every(isEntry)) throw Error('导入清单格式错误');
const entries: Entry[] = raw;
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
for (const entry of entries) {
  if (hash(fs.readFileSync(path.join(directory, entry.file))) !== entry.sha256)
    throw Error(`源图校验失败：${entry.title}`);
}
const marker = '20261107-afternoon-character-images';
const find = (entry: Entry): Asset | undefined => db.prepare(`SELECT * FROM character_asset
  WHERE title=? AND category=? AND source_note LIKE ?`).get(entry.title, entry.category, `%${marker}%`);
const api = `http://127.0.0.1:${config.port}/api/`;
let token: string | null = null;
async function request(endpoint: string, method = 'GET', body?: FormData | object): Promise<unknown> {
  const multipart = body instanceof FormData;
  const response = await fetch(api + endpoint, { method,
    headers: { Cookie: `${SESSION_COOKIE}=${token}`, ...(body && !multipart ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? multipart ? body : JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw Error(`${endpoint}: ${response.status} ${(await response.text()).slice(0, 300)}`);
  return response.json();
}
try {
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'verify', merchant, devices, images: entries.length }));
  if (apply) {
    const backups = path.join(config.dataDir, 'backups');
    fs.mkdirSync(backups, { recursive: true });
    const backup = path.join(backups, `before-character-images-${Date.now()}.db`);
    await db.backup(backup);
    console.log(JSON.stringify({ backup }));
    const admin = db.prepare(`SELECT id FROM account WHERE role='admin' AND status!='disabled' ORDER BY id LIMIT 1`).get();
    if (!admin) throw Error('未找到可用管理员');
    token = createSession(db, admin.id, { ttlMs: 30 * 60_000, now: Date.now });
    for (const entry of entries) {
      let asset = find(entry);
      if (!asset) {
        await request('admin/characters', 'POST', { title: entry.title, category: entry.category,
          sourceNote: `用户2026-11-07下午提供图片.rar/${entry.source}，按要求导入demo测试设备。来源批次：${marker}`,
          sort: entry.sort, enabled: true, deviceIds: devices.map(device => device.id) });
        asset = find(entry);
      }
      if (!asset) throw Error(`创建后未找到素材：${entry.title}`);
      if (!asset.image_path || !asset.xmax_url) {
        const form = new FormData();
        form.append('file', new Blob([fs.readFileSync(path.join(directory, entry.file))],
          { type: 'image/png' }), path.basename(entry.file));
        await request(`admin/characters/${asset.id}/image`, 'POST', form);
      }
      console.log(JSON.stringify({ uploaded: entry.title, id: asset.id }));
    }
  }
  const counts: Record<string, number> = {};
  for (const entry of entries) {
    const asset = find(entry);
    if (!asset?.enabled || !asset.image_path || !asset.xmax_url) throw Error(`素材未就绪：${entry.title}`);
    const stored = path.resolve(config.dataDir, 'media', asset.image_path);
    if (hash(fs.readFileSync(stored)) !== entry.sha256) throw Error(`线上原图不一致：${entry.title}`);
    for (const device of devices) {
      const assigned = db.prepare(`SELECT 1 FROM device_content WHERE device_id=? AND kind='character' AND content_id=?`)
        .get(device.id, asset.id);
      if (!assigned) throw Error(`设备未分配：${device.code}/${entry.title}`);
    }
    counts[entry.category] = (counts[entry.category] ?? 0) + 1;
  }
  const integrity = db.pragma('integrity_check', { simple: true });
  if (integrity !== 'ok') throw Error('数据库完整性检查未通过');
  const report = { verified: entries.length, counts, devices, originalSha256Matched: true,
    xmaxReady: entries.length, paidSessionsStarted: 0 };
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'character-catalog-'));
  const copyPath = path.join(temporary, 'isolated.db');
  await db.backup(copyPath);
  const isolated = new Database(copyPath);
  let app;
  try {
    const [{ buildApp }, { sha256 }] = await Promise.all([
      fromApp('src/app.js'), fromApp('src/lib/tokens.js')]);
    const deviceToken = 'isolated-character-catalog-check';
    isolated.prepare('UPDATE device SET secret_hash=? WHERE id=?').run(sha256(deviceToken), devices[0].id);
    app = await buildApp({ db: isolated, config, fetchImpl: async () => {
      throw Error('目录核验不允许启动上游请求');
    } });
    const response = await app.inject({ method: 'GET', url: '/api/device/consumer-catalog',
      headers: { authorization: `Bearer ${deviceToken}` } });
    if (response.statusCode !== 200) throw Error(`设备目录返回 ${response.statusCode}`);
    const catalog = response.json();
    for (const entry of entries) {
      const asset = find(entry);
      if (!catalog.characters.some((item: { id: number }) => item.id === asset?.id))
        throw Error(`设备接口未返回素材：${entry.title}`);
      const image = await fetch(`${api}media/${asset?.image_path}`, { signal: AbortSignal.timeout(15_000) });
      if (!image.ok || hash(Buffer.from(await image.arrayBuffer())) !== entry.sha256)
        throw Error(`图片接口校验失败：${entry.title}`);
    }
    console.log(JSON.stringify({ deviceCatalogStatus: response.statusCode,
      visibleCharacters: catalog.characters.length, accessMode: catalog.accessMode.character,
      mediaHashChecked: entries.length, upstreamCalls: 0, isolatedDatabase: true }));
  } finally {
    if (app) await app.close();
    isolated.close();
    fs.rmSync(temporary, { recursive: true });
  }
  fs.writeFileSync(path.join(directory, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  if (token) revokeSession(db, token);
  db.close();
}
