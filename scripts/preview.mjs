import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb } from '../apps/server/src/db.js';
import { buildApp } from '../apps/server/src/app.js';
import { loadConfig } from '../apps/server/src/config.js';
import { createApprovedMerchant } from '../apps/server/src/lib/accounts.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const dataDir = path.resolve(process.env.DATA_DIR);
const config = loadConfig({
  DATA_DIR: dataDir, PORT: process.env.PORT || '18300',
  ADMIN_USERNAME: 'preview_admin', ADMIN_PASSWORD: randomBytes(12).toString('hex'),
});
fs.mkdirSync(dataDir, { recursive: true });
const db = openDb(path.join(dataDir, 'preview.db'));
const merchantPassword = randomBytes(12).toString('hex');
const app = await buildApp({ db, config, logger: { level: 'info', file: path.join(process.env.LOG_DIR, 'preview-server.jsonl') } });
if (!db.prepare("SELECT 1 FROM account WHERE username='preview_shop'").get()) {
  await createApprovedMerchant(db, { username: 'preview_shop', password: merchantPassword,
    brandName: '预览商家', now: Date.now });
}
// 仅保存在隔离预览数据目录中；复用预览数据时，不覆盖原账号口令。
const credentials = path.join(dataDir, 'credentials.json');
if (!fs.existsSync(credentials)) {
  fs.writeFileSync(credentials, JSON.stringify({ admin: { username: config.adminUsername, password: config.adminPassword },
    merchant: { username: 'preview_shop', password: merchantPassword } }, null, 2));
}
console.log(`Local preview credentials: ${credentials}`);
await app.listen({ host: '127.0.0.1', port: config.port });
console.log(`API ready: http://127.0.0.1:${config.port}; project: ${root}`);
const timer = setInterval(() => app.pollRecharges(), 5000);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
  clearInterval(timer);
  await app.close();
  db.close();
  process.exit(0);
});
