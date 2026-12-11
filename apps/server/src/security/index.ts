import type { FastifyInstance } from 'fastify';
import { createEvents } from './events.ts';
import { createGate } from './gate.ts';
import { createIpRules } from './ipRules.ts';
import { createUsage } from './usage.ts';
import { isSecurityMode, type SecurityContext, type SecurityMode } from './types.ts';

export function createSecurity(ctx: SecurityContext) {
  const { db, now } = ctx;
  const events = createEvents(db, now), rules = createIpRules(db, now);
  const configured = db.prepare<{ value: string }>("SELECT value FROM setting WHERE key='security_mode'").get()?.value;
  let settingMode: SecurityMode = isSecurityMode(configured) ? configured : 'observe';
  const modeEnv = ctx.config.security.modeEnv;
  const currentMode = (): SecurityMode => isSecurityMode(modeEnv) ? modeEnv : settingMode;
  const gate = createGate({ db, events, rules, now, currentMode });
  const usage = createUsage(db, now, gate.emit);
  function flush() { events.flush(); rules.flushHits(); usage.flush(); }
  function setMode(mode: SecurityMode) {
    db.prepare("UPDATE setting SET value=?,updated_at=? WHERE key='security_mode'").run(mode, now());
    settingMode = mode;
  }
  function install(app: FastifyInstance) {
    gate.install(app);
    const safeRun = (name: string, task: () => void) => {
      try { task(); } catch (err) { app.log.error({ err, task: name }, 'security background task failed'); }
    };
    const every = (ms: number, name: string, task: () => void) => setInterval(() => safeRun(name, task), ms).unref();
    const timers = [
      every(2000, 'flush', () => { events.flush(); rules.flushHits(); }),
      every(30_000, 'usage.flush', usage.flush),
      every(60_000, 'refresh', () => { rules.refreshProtected(); gate.prune(); usage.checkDaily(); }),
      every(600_000, 'rules.purge', rules.purge),
      every(6 * 3600_000, 'purge', () => { events.purge(); usage.purge(); }),
      setTimeout(() => safeRun('startup.purge', () => { events.purge(); usage.purge(); }), 60_000).unref(),
    ];
    app.addHook('onClose', async () => {
      for (const timer of timers) clearTimeout(timer);
      flush();
    });
  }
  return { events, rules, usage, signals: { emit: gate.emit, record: gate.record }, flush, install,
    currentMode, setMode, score: gate.score, modeSource: modeEnv ? 'env' : 'setting' };
}
export type Security = ReturnType<typeof createSecurity>;
export interface SecurityRouteContext extends SecurityContext { security: Security }
