'use strict';
// End to end over sockets: each discharge check of NHA's discharge guideline (27 Nov 2026), plus PAYR-1375, 1376
// and 1363. The bad request comes back as the plain error body the HIMS gets for any PAYR refusal; the fixed
// discharge comes back on claim/on_submit with workflow 261.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const fs = require('fs');
const jwe = require('../src/server/jwe');
const H = require('./server.helpers');
const E = require('./engine.helpers');
const { CASES, build } = require('./discharge.cases');
const { createApp } = require('../src/server/app');

const hims = H.keyPair();
let app, port, lis, token, cert;

test.before(async () => {
  lis = H.listener();
  await new Promise(r => lis.server.listen(0, '127.0.0.1', r));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmjaymock-dis-'));
  app = createApp({ port: 0, dataDir, callbackBase: 'http://127.0.0.1:' + lis.server.address().port,
    himsCertPem: hims.publicPem, himsCertPath: '/nonexistent', policiesPath: '/nonexistent', defaultDelayMs: 10, logToFile: false });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  port = app.server.address().port;
  token = await H.session(port);
  cert = (await H.request(port, 'POST', '/participanthcxservice/fetch/certs', { participantid: '1518@hcx' })).json.encryption_cert;
});
test.after(async () => { await app.close(); await new Promise(r => lis.server.close(r)); });
test.beforeEach(async () => { await app.idle(); lis.got.length = 0; await H.request(port, 'POST', '/mock/fault', { reset: true }); await H.request(port, 'POST', '/mock/scenario', { scenario: 'auto' }); });

async function send(action, bundle, workflowId, extraHeader) {
  const header = Object.assign(H.himsHeader({ workflowId }), extraHeader || {});
  const res = await H.request(port, 'POST', '/hcx/v1/' + action, { payload: H.himsEncrypt(JSON.stringify(bundle), cert, header) }, { bearer_auth: 'Bearer ' + token });
  assert.strictEqual(res.status, 202);
  const got = await lis.waitFor(1); await app.idle();
  const g = got[got.length - 1]; lis.got.length = 0;
  const body = JSON.parse(g.body);
  return { path: g.path, body, header: body.payload ? jwe.decrypt(body.payload, hims.privatePem).header : body };
}
let adm = 8000;
// an approved pre-auth for a member of its own (one open pre-auth per member, PAYR-1238)
async function preauth() {
  const a = 'A/' + (++adm) + '/26', member = 'SBXD' + adm;
  const header = H.himsHeader({ workflowId: '12' });
  await H.request(port, 'POST', '/hcx/v1/preauth/submit', { payload: H.himsEncrypt(JSON.stringify(E.bundle({ admissionId: a, member })), cert, header) }, { bearer_auth: 'Bearer ' + token, 'x-mock-scenario': 'approve' });
  const got = await lis.waitFor(2); await app.idle();
  const cr = jwe.decrypt(JSON.parse(got[1].body).payload, hims.privatePem);
  lis.got.length = 0;
  const ref = JSON.parse(cr.payload).entry.find(e => e.resource.resourceType === 'ClaimResponse').resource.preAuthRef;
  return { ref, a, member };
}

for (const [code, bad, good, badH, goodH] of CASES) {
  test(`server: ${code} on workflow 14, then the fixed discharge gets 261`, async () => {
    const p = await preauth();
    const r = await send('claim/submit', build(bad, { preAuthRef: p.ref, admissionId: p.a, member: p.member }), '14', badH);
    assert.strictEqual(r.path, '/v1/claim/on_submit');
    assert.strictEqual(r.header['x-hcx-error_details'].code, code, JSON.stringify(r.header['x-hcx-error_details']));
    const g = await send('claim/submit', build(good, { preAuthRef: p.ref, admissionId: p.a, member: p.member }), '14', goodH);
    assert.strictEqual(g.header['x-hcx-workflow_id'], '261', JSON.stringify(g.header['x-hcx-error_details']));
  });
}

test('server: PAYR-1375 on preauth/submit with workflow 14', async () => {
  const r = await send('preauth/submit', E.bundle({ admissionId: 'A/8990/26', member: 'SBXD8990' }), '14');
  assert.strictEqual(r.header['x-hcx-error_details'].code, 'PAYR-1375');
});

test('server: PAYR-1376 and PAYR-1363 on a workflow 16 claim, then the claim passes', async () => {
  const p = await preauth();
  const claim = o => E.bundle(Object.assign({ use: 'claim', preAuthRef: p.ref, admissionId: p.a, member: p.member, discharged: '2026-11-18T12:00:00+05:30' }, o));
  assert.strictEqual((await send('claim/submit', claim({ consent: true }), '16')).header['x-hcx-error_details'].code, 'PAYR-1376');
  assert.strictEqual((await send('claim/submit', E.discharge({ preAuthRef: p.ref, admissionId: p.a, member: p.member }), '14')).header['x-hcx-workflow_id'], '261');
  assert.strictEqual((await send('claim/submit', claim({}), '16')).header['x-hcx-error_details'].code, 'PAYR-1363');
  const ok = await send('claim/submit', claim({ consent: true }), '16');
  assert.strictEqual(ok.header['x-hcx-error_details'].code, '100', JSON.stringify(ok.header['x-hcx-error_details']));
});
