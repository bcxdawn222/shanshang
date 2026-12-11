import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire('/opt/shanshang/current/server/package.json');
const Database = require('better-sqlite3');
const dbPath = '/var/lib/shanshang/shanshang.db';
const db = new Database(dbPath, { readonly: true, fileMustExist: true });
if (db.pragma('integrity_check', { simple: true }) !== 'ok') throw Error('Database integrity failed');
if (db.pragma('foreign_key_check').length) throw Error('Foreign key check failed');
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
const counts = {};
for (const { name } of tables) {
  counts[name] = db.prepare(`SELECT COUNT(*) n FROM "${name.replaceAll('"', '""')}"`).get().n;
}
const ledgerErrors = db.prepare(`SELECT COUNT(*) n FROM merchant m WHERE m.balance_milli <>
  (SELECT COALESCE(SUM(l.amount_milli),0) FROM point_ledger l WHERE l.merchant_id=m.account_id)`).get().n;
if (ledgerErrors) throw Error('Merchant ledger balance mismatch');
db.close();
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function tree(directory) {
  const digest = createHash('sha256');
  let count = 0;
  function visit(current) {
    for (const name of fs.readdirSync(current).sort()) {
      const file = path.join(current, name);
      if (fs.statSync(file).isDirectory()) visit(file);
      else {
        count++;
        digest.update(`${path.relative(directory, file)}\0${hash(file)}\n`);
      }
    }
  }
  visit(directory);
  return { count, sha256: digest.digest('hex') };
}
console.log(JSON.stringify({
  database: hash(dbPath), counts, integrity: 'ok', ledgerErrors,
  media: tree('/var/lib/shanshang/media'),
  release: tree(fs.realpathSync('/opt/shanshang/current')),
}));
