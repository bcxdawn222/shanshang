import { readdirSync } from 'node:fs';
import Database from 'better-sqlite3';

const [dbFile, migrationsDir] = process.argv.slice(2);
if (!dbFile || !migrationsDir) {
  console.error('Usage: node migrationDiff.js <database> <target-migrations-directory>');
  process.exitCode = 1;
} else {
  try {
    const known = new Set(readdirSync(migrationsDir).filter(name => name.endsWith('.sql')));
    const db = new Database(dbFile, { readonly: true, fileMustExist: true });
    try {
      const applied = db.prepare('SELECT name FROM schema_migration ORDER BY name').pluck().all();
      const extra = applied.filter(name => !known.has(name));
      if (extra.length) {
        process.stdout.write(`${extra.join('\n')}\n`);
        process.exitCode = 2;
      }
    } finally {
      db.close();
    }
  } catch (error) {
    console.error(`Migration check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
