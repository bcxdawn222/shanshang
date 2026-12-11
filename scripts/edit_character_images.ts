import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 由 Node 读取只允许 root 访问的环境文件后，以服务账户操作数据。
if (process.getuid?.() === 0 && process.setgid && process.setuid) {
  process.setgid('shanshang');
  process.setuid('shanshang');
}

interface Patch {
  title: string; category: string; file: string; sha256: string; originalSha256: string;
  width: number; height: number; changedPixels: number;
}
interface Asset {
  id: number; title: string; category: string; image_path: string; xmax_url: string;
  source_note: string; enabled: number; sort: number; created_at: number; updated_at: number;
}
const directory = path.dirname(fileURLToPath(import.meta.url));
const release = fs.realpathSync('/opt/shanshang/current');
const fromApp = (name: string) => import(pathToFileURL(path.join(release, 'server', name)).href);
const [{ default: Database }, { loadConfig }, { createSession, revokeSession, SESSION_COOKIE }] =
  await Promise.all([fromApp('node_modules/better-sqlite3/lib/index.js'),
    fromApp('src/config.js'), fromApp('src/lib/session.js')]);
const action = process.argv[2];
if (!['inspect', 'apply', 'verify'].includes(action)) throw Error('操作无效');
const raw: unknown = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
function isPatch(value: unknown): value is Patch {
  return value !== null && typeof value === 'object' &&
    'title' in value && typeof value.title === 'string' &&
    'category' in value && ['game', 'cartoon'].includes(String(value.category)) &&
    'file' in value && typeof value.file === 'string' && /^images\/\d{3}\.png$/.test(value.file) &&
    'sha256' in value && typeof value.sha256 === 'string' && /^[a-f0-9]{64}$/.test(value.sha256) &&
    'originalSha256' in value && typeof value.originalSha256 === 'string' && /^[a-f0-9]{64}$/.test(value.originalSha256) &&
    'width' in value && typeof value.width === 'number' && value.width > 0 &&
    'height' in value && typeof value.height === 'number' && value.height > 0 &&
    'changedPixels' in value && typeof value.changedPixels === 'number' && value.changedPixels > 0;
}
if (!Array.isArray(raw) || raw.length !== 16 || !raw.every(isPatch)) throw Error('替换清单无效');
const patches: Patch[] = raw;
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
for (const patch of patches)
  if (hash(fs.readFileSync(path.join(directory, patch.file))) !== patch.sha256) throw Error('待上传文件哈希不符');
const config = loadConfig();
const db = new Database(config.dbFile, { fileMustExist: true, readonly: action !== 'apply' });
const before: Asset[] = db.prepare('SELECT * FROM character_asset ORDER BY id').all();
const assignmentsBefore = JSON.stringify(db.prepare('SELECT * FROM device_content ORDER BY device_id,kind,content_id').all());
const targets = patches.map(patch => {
  const rows = before.filter(row => row.title === patch.title && row.category === patch.category &&
    row.source_note.includes('20261107-afternoon-character-images'));
  if (rows.length !== 1) throw Error(`对应素材不唯一：${patch.title}`);
  const row = rows[0];
  const currentHash = hash(fs.readFileSync(path.join(config.dataDir, 'media', row.image_path)));
  const expected = action === 'verify' ? patch.sha256 : patch.originalSha256;
  if (currentHash !== expected) throw Error(`当前线上素材已变化，停止：${row.id}/${patch.title}`);
  return { patch, row };
});
let token: string | null = null;
try {
  console.log(JSON.stringify({ action, release, matched: targets.length,
    assets: targets.map(({ row }) => ({ id: row.id, title: row.title, category: row.category })) }));
  if (action === 'inspect') {
    console.log(JSON.stringify({ originalHashesMatched: 16, databaseReadOnly: true, generationSessionsStarted: 0 }));
  } else {
    if (action === 'apply') {
      const backup = path.join(directory, `before-${Date.now()}.db`);
      await db.backup(backup);
      fs.writeFileSync(path.join(directory, 'before-assets.json'), JSON.stringify(targets.map(({ row }) => row), null, 2));
      console.log(JSON.stringify({ backup, oldImagesRetained: true }));
      const admin = db.prepare("SELECT id FROM account WHERE role='admin' AND status!='disabled' ORDER BY id LIMIT 1").get();
      if (!admin) throw Error('没有可用管理员');
      token = createSession(db, admin.id, { ttlMs: 30 * 60_000, now: Date.now });
      for (const { patch, row } of targets) {
        const form = new FormData();
        form.append('file', new Blob([fs.readFileSync(path.join(directory, patch.file))],
          { type: 'image/png' }), path.basename(patch.file));
        const response = await fetch(`http://127.0.0.1:${config.port}/api/admin/characters/${row.id}/image`, {
          method: 'POST', headers: { Cookie: `${SESSION_COOKIE}=${token}` }, body: form,
          signal: AbortSignal.timeout(90_000),
        });
        if (!response.ok) throw Error(`素材 ${row.id} 上传失败：${response.status} ${(await response.text()).slice(0, 160)}`);
        console.log(JSON.stringify({ updated: row.id, title: row.title }));
      }
    }
    const after: Asset[] = db.prepare('SELECT * FROM character_asset ORDER BY id').all();
    if (after.length !== before.length) throw Error('素材数量变化');
    const ids = new Set(targets.map(({ row }) => row.id));
    for (const row of after) {
      const old = before.find(item => item.id === row.id);
      if (!old) throw Error('出现未知素材');
      if (!ids.has(row.id)) {
        if (JSON.stringify(old) !== JSON.stringify(row)) throw Error(`范围外素材变化：${row.id}`);
      } else {
        for (const key of ['title', 'category', 'source_note', 'enabled', 'sort', 'created_at'] as const)
          if (old[key] !== row[key]) throw Error(`素材业务字段变化：${row.id}/${key}`);
      }
    }
    if (assignmentsBefore !== JSON.stringify(db.prepare('SELECT * FROM device_content ORDER BY device_id,kind,content_id').all()))
      throw Error('设备内容分配变化');
    for (const { patch, row } of targets) {
      const saved = after.find(item => item.id === row.id)!;
      if (hash(fs.readFileSync(path.join(config.dataDir, 'media', saved.image_path))) !== patch.sha256)
        throw Error(`存储哈希不符：${row.id}`);
      if (!saved.xmax_url || (action === 'apply' && saved.xmax_url === row.xmax_url))
        throw Error(`上游参考图未替换：${row.id}`);
      for (const url of [`http://47.100.226.164/sl/api/media/${saved.image_path}`, saved.xmax_url]) {
        const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
        if (!response.ok || hash(Buffer.from(await response.arrayBuffer())) !== patch.sha256)
          throw Error(`公开图片或上游参考图不符：${row.id}`);
      }
      console.log(JSON.stringify({ verified: row.id, title: row.title, sha256: patch.sha256,
        mediaPath: saved.image_path, publicHashMatched: true, upstreamHashMatched: true }));
    }
    if (db.pragma('integrity_check', { simple: true }) !== 'ok') throw Error('完整性检查失败');
    if (db.pragma('foreign_key_check').length) throw Error('外键检查失败');
    console.log(JSON.stringify({ verified: targets.length, assignmentsUnchanged: true,
      otherAssetsUnchanged: true, generationSessionsStarted: 0, integrity: 'ok' }));
  }
} finally {
  if (token) revokeSession(db, token);
  db.close();
}
