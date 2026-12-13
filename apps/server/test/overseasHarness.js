import assert from 'node:assert/strict';
import { sha256, randomToken } from '../src/lib/tokens.js';
import { approve, loginAdmin, makeApp, registerMerchant } from './helpers.js';

export async function overseasFixture(t, env = {}) {
  const h = await makeApp({ env });
  t.after(() => h.close());
  const admin = await loginAdmin(h.app);
  const merchant = await registerMerchant(h.app);
  await approve(h.app, admin, merchant.id);
  const inject = (method, url, payload, cookie = merchant.cookie) => h.app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });
  const putSettings = patch => inject('PUT', '/api/admin/settings/overseas', patch, admin);
  function device(merchantId = merchant.id) {
    const token = randomToken();
    const id = Number(h.db.prepare(`INSERT INTO device(code,secret_hash,status,name,created_at,merchant_id)
      VALUES(?,?,'bound','test',?,?)`).run(randomToken().slice(0,8), sha256(token), h.now(), merchantId).lastInsertRowid);
    return { id, token };
  }
  const deviceRequest = (device, method, url, payload) => h.app.inject({ method, url, payload, headers: { authorization: `Bearer ${device.token}` } });
  function garment({ merchantId = merchant.id, status = 'reviewing', confirmMode = 'auto', minutes = 60, title = '测试服饰' } = {}) {
    return Number(h.db.prepare(`INSERT INTO garment(merchant_id,title,gender,image_key,status,available_at,created_at,updated_at,confirm_mode)
      VALUES(?,?,'male','garments/test.jpg',?,?,?,?,?)`).run(merchantId,title,status,h.now()+minutes*60000,h.now(),h.now(),confirmMode).lastInsertRowid);
  }
  async function upload(gender = 'male') {
    const boundary = '----overseas-upload';
    const fields = { title: 'uploaded', gender, collectionKey: gender, placement: 'display', overflowToWarehouse: 'true' };
    const parts = Object.entries(fields).map(([key,value]) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`));
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
      Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]), Buffer.alloc(64,1)]),Buffer.from(`\r\n--${boundary}--\r\n`));
    const response = await h.app.inject({ method: 'POST', url: '/api/merchant/garments', headers: {
      cookie: merchant.cookie, 'content-type': `multipart/form-data; boundary=${boundary}`,
    }, payload: Buffer.concat(parts) });
    assert.equal(response.statusCode,201,response.body);
    return response.json().garment;
  }
  return { ...h, admin, merchant, inject, putSettings, device, deviceRequest, garment, upload };
}
