import { randomToken, sha256 } from '../src/lib/tokens.js';
import { makeApp } from './helpers.js';

export async function securityFixture(t, options = {}) {
  const h = await makeApp(options);
  t.after(() => h.close());
  function device(merchantId = null) {
    const token = randomToken(), code = randomToken().slice(0, 8).toUpperCase();
    const id = Number(h.db.prepare(`INSERT INTO device(code,secret_hash,status,name,created_at,merchant_id)
      VALUES(?,?,'bound','test',?,?)`).run(code, sha256(token), h.now(), merchantId).lastInsertRowid);
    return { id, code, token };
  }
  function merchant(name = randomToken().slice(0, 8), balanceMilli = 10_000) {
    const id = Number(h.db.prepare(`INSERT INTO account(role,username,password_hash,status,created_at,updated_at)
      VALUES('merchant',?,'test','approved',?,?)`).run(name, h.now(), h.now()).lastInsertRowid);
    h.db.prepare("INSERT INTO merchant(account_id,brand_name,balance_milli) VALUES(?,'test',?)").run(id, balanceMilli);
    return id;
  }
  function garment(merchantId, url, deletedAt = null) {
    return Number(h.db.prepare(`INSERT INTO garment
      (merchant_id,title,gender,image_key,status,available_at,xmax_url,created_at,updated_at,deleted_at)
      VALUES(?,'test','female','test.jpg','ready',0,?,?,?,?)`)
      .run(merchantId, url, h.now(), h.now(), deletedAt).lastInsertRowid);
  }
  const headers = (d, token) => ({ authorization: `Bearer ${d.token}`, ...(token ? { 'x-rt-token': token } : {}) });
  async function issue(d, reuse = false) {
    const response = await h.app.inject({ method: 'POST', url: '/api/device/rt-token', headers: headers(d),
      payload: reuse ? { reuse: true } : {} });
    if (response.statusCode !== 200) throw new Error(response.body);
    return response.json();
  }
  const block = (ip, extra = {}) => h.app.security.rules.save({
    cidr: ip, kind: 'block', source: 'manual', reason: 'test', signal: null,
    strikes: 0, expires_at: null, created_by: null, ...extra,
  });
  return { ...h, device, merchant, garment, headers, issue, block };
}

export function fakeEngine() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/temporary-api-key'))
      return Response.json({ data: { temporaryApiKey: 'private-upstream-key', expireTimestamp: null, pointsLimit: 200 } });
    return Response.json({ success: true, data: { sessionUid: 'session-001' } });
  };
  return { fetchImpl, calls };
}
