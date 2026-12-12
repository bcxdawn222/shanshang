import fs from 'node:fs';
import path from 'node:path';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { purgeExpiredSnapshots } from './lib/snapshots.js';
import { purgeExpiredSessions } from './lib/session.js';
import { createLocalStorage } from './lib/storage.js';
import { promoteDue } from './lib/garments.js';
import { purgeExpiredRecordings } from './consumer/recordings.ts';
import { autoGenerateSettlements } from './lib/hourSettlement.ts';
import { redact } from './security/events.ts';

const config = loadConfig();
fs.mkdirSync(config.dataDir, { recursive: true });
const db = openDb(config.dbFile);
const logDir = path.resolve(process.env.LOG_DIR || path.join(config.dataDir, 'logs'));
fs.mkdirSync(logDir, { recursive: true });
const app = await buildApp({ config, db, logger: {
  level: 'info', file: path.join(logDir, 'server.jsonl'),
  redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers.x-rt-token',
    'res.headers.set-cookie'],
} });

process.on('uncaughtExceptionMonitor', (err, origin) => {
  app.log.fatal({
    origin,
    error: err instanceof Error ? redact(err.message) : undefined,
    stack: err instanceof Error && typeof err.stack === 'string' ? redact(err.stack, 4096) : undefined,
  }, 'fatal process error');
});

if (process.env.NODE_ENV === 'production') {
  if (!config.trustProxy) app.log.warn('TRUST_PROXY is disabled in production');
  if (!config.cookieSecure) app.log.warn('COOKIE_SECURE is disabled in production');
}

const hasAdmin = db.prepare("SELECT 1 FROM account WHERE role = 'admin'").get();
if (!hasAdmin) app.log.warn('还没有超级管理员：请设置 ADMIN_USERNAME / ADMIN_PASSWORD 后重启');

const timers = [];
const inFlight = new Set();
let shuttingDown = false;

function track(promise) {
  inFlight.add(promise);
  promise.finally(() => inFlight.delete(promise));
  return promise;
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'server shutting down');
  for (const timer of timers) clearInterval(timer);
  try {
    await app.close();
  } catch (err) {
    app.log.error({ err }, 'app close failed');
  }
  if (inFlight.size) {
    await Promise.race([
      Promise.allSettled([...inFlight]),
      new Promise((resolve) => setTimeout(resolve, 15_000).unref()),
    ]);
  }
  try {
    if (db.open) {
      db.pragma('optimize');
      db.close();
    }
  } catch (err) {
    app.log.error({ err }, 'db close failed');
  }
  process.exit(0);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    void shutdown(signal);
  });
}

await app.listen({ host: config.host, port: config.port });

// 每小时清理一次过期快照、录像与会话（buildApp 里不起定时器，测试不会挂住）
const purgeCtx = { db, storage: createLocalStorage(path.join(config.dataDir, 'media')), now: Date.now };
const purge = () => {
  if (shuttingDown) return;
  track(
    purgeExpiredSnapshots(purgeCtx)
      .then(({ purged }) => purged && app.log.info({ purged }, 'expired snapshots purged'))
      .catch((err) => app.log.error({ err }, 'purge snapshots failed')),
  );
};
const purgeVideos = () => {
  if (shuttingDown) return;
  track(
    purgeExpiredRecordings(purgeCtx)
      .then(({ purged }) => purged && app.log.info({ purged }, 'expired recordings purged'))
      .catch((err) => app.log.error({ err }, 'purge recordings failed')),
  );
};
const maintainDb = () => {
  if (shuttingDown || !db.open) return;
  try {
    const purged = purgeExpiredSessions(db, Date.now());
    if (purged) app.log.info({ purged }, 'expired sessions purged');
    db.pragma('optimize');
  } catch (err) {
    app.log.error({ err }, 'db maintenance failed');
  }
};
purge();
purgeVideos();
maintainDb();
timers.push(setInterval(purge, 3600_000).unref());
timers.push(setInterval(purgeVideos, 3600_000).unref());
timers.push(setInterval(maintainDb, 3600_000).unref());
// 按小时计费：每月 5 日（北京时间）起生成上月结算单；每小时检查一次，重复执行不会多生成
const settle = () => {
  if (shuttingDown || !db.open) return;
  try {
    const created = autoGenerateSettlements(db, Date.now());
    if (created) app.log.info({ created }, 'hour settlements generated');
  } catch (err) {
    app.log.error({ err }, 'hour settlement generation failed');
  }
};
settle();
timers.push(setInterval(settle, 3600_000).unref());
timers.push(
  setInterval(() => {
    if (shuttingDown || !db.open) return;
    try { promoteDue(db, Date.now()); }
    catch (err) { app.log.error({ err }, 'scheduled garment publication failed'); }
  }, 15_000).unref(),
);
// 纯本地消费者会话超时与未使用自动退款推进独立短周期运行，不受外网支付查单阻塞
timers.push(
  setInterval(() => {
    if (shuttingDown || !db.open) return;
    try { app.tickConsumerLocal(); }
    catch (err) { app.log.error({ err }, 'consumer local tick failed'); }
  }, 5000).unref(),
);
let querying = false;
const queryPayments = () => {
  if (shuttingDown || querying) return;
  querying = true;
  track(
    app.pollRecharges()
      .catch((err) => app.log.error({ err }, 'recharge polling failed'))
      .finally(() => { querying = false; }),
  );
};
queryPayments();
timers.push(setInterval(queryPayments, 5000).unref());
let reconcilingStale = false;
const reconcileStale = () => {
  if (shuttingDown || reconcilingStale || !db.open) return;
  reconcilingStale = true;
  track(
    app.reconcileStaleRecharges()
      .then((res) => {
        if (res?.scanned) app.log.info(res, 'stale recharge reconciliation finished');
      })
      .catch((err) => app.log.error({ err }, 'stale recharge reconciliation failed'))
      .finally(() => { reconcilingStale = false; }),
  );
};
timers.push(setInterval(reconcileStale, 6 * 3600_000).unref());
