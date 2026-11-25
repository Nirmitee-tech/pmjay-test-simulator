'use strict';
// NHA's Payer Service as the HIMS's Adjudication tab calls it: get/user-role names 1518's desk, wrapper/process/case
// takes one action there. Answer shapes are NHA's real answers (src/server/payerdesk.js says where each came from).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const fs = require('fs');
const jwe = require('../src/server/jwe');
const H = require('./server.helpers');
const { createApp } = require('../src/server/app');
const engine = require('../src/engine');
const PD = require('../src/server/payerdesk');

const hims = H.keyPair();
let app, port, lis, token, payerCert;
const ROLE = '/pmjay/sbxhcx/nhcxpayerservice/v1/get/user-role';
const ACT = '/pmjay/hcx/nhcxpayerservice/wrapper/process/case';

test.before(async () => {
  lis = H.listener();
  await new Promise(r => lis.server.listen(0, '127.0.0.1', r));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmjaymock-desk-'));
  app = createApp({ port: 0, dataDir, callbackBase: 'http://127.0.0.1:' + lis.server.address().port,
    himsCertPem: hims.publicPem, himsCertPath: '/nonexistent', policiesPath: '/nonexistent', defaultDelayMs: 20, logToFile: false });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  port = app.server.address().port;
  token = await H.session(port);
  payerCert = (await H.request(port, 'POST', '/participanthcxservice/fetch/certs', { participantid: '1518@hcx' }, { bearer_auth: 'Bearer ' + token })).json.encryption_cert;
});
test.after(async () => { await app.close(); await new Promise(r => lis.server.close(r)); });
test.beforeEach(async () => { await app.idle(); lis.got.length = 0; });

const auth = () => ({ bearer_auth: 'Bearer ' + token });
const role = id => H.request(port, 'POST', ROLE, { caseid: id, payerid: '1518' }, auth());
function act(id, action, usecase, corr, extra) {
  return H.request(port, 'POST', ACT, Object.assign({ casenumber: id, action, receivercode: '1518', usecase, correlationid: corr,
    sendercode: '1000000001', memberid: 'SBXSTG269', remarks: 'reason' }, extra || {}), auth());
}
function dispatched(r, entity) {
  assert.strictEqual(r.status, 200);
  assert.match(r.json.timestamp, /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}:\d{3}$/);
  assert.deepStrictEqual(r.json.result, { sender_code: null, recipient_code: null, entity_type: entity, protocol_status: 'request.dispatched' });
  assert.strictEqual(r.json.error, null);
  assert.strictEqual(r.json.api_call_id, null);
}

test('the desks and their actions are NHA guide table, exactly', () => {
  assert.deepStrictEqual(Object.keys(PD.DESKS), ['PPD-Trust', 'CEX-Trust', 'CPD-Trust', 'Medical Audit Committee', 'ACO-Trust', 'SHA-Trust', 'Claim Review Committee']);
  assert.deepStrictEqual(Object.keys(PD.DESKS['CPD-Trust'].actions), ['cpdApprove', 'cpdReject', 'Pending']);
  assert.deepStrictEqual(Object.keys(PD.DESKS['Medical Audit Committee'].actions), ['Approve', 'Reject', 'iQuery']);
  assert.strictEqual(PD.DESKS['Claim Review Committee'].useCase, 'Claim Review Committee');
  assert.strictEqual(PD.caseId('PMJAY/HP/S/2024/R2/2026112010000096'), '2026112010000096');
});

test('an unknown case answers No Data found in NHA words, with HTTP 200', async () => {
  const r = await role('2026092910000086');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json, { currentuserrole: null, errormessage: 'No Data found with the caseid 2026092910000086. Please use the current active case id.' });
});

test('no token, no answer', async () => {
  const r = await H.request(port, 'POST', ROLE, { caseid: '2026111810000228', payerid: '1518' });
  assert.strictEqual(r.status, 401);
});

test('the claim chain measured on 19 Nov: CEX Forward, CPD cpdApprove, ACO Approve, SHA Approve, then No Data found', async () => {
  const id = '2026111910000229';
  await H.request(port, 'POST', '/mock/payer-desk', { caseid: id, desk: 'CEX-Trust', correlationId: 'c-229' });
  assert.strictEqual((await role(id)).json.currentuserrole, 'CEX-Trust');
  dispatched(await act(id, 'Forward', 'CLAIM', 'c-229'), 'claim');
  assert.strictEqual((await role(id)).json.currentuserrole, 'CPD-Trust');
  dispatched(await act(id, 'cpdApprove', 'CLAIM', 'c-229'), 'claim');
  assert.strictEqual((await role(id)).json.currentuserrole, 'ACO-Trust');
  dispatched(await act(id, 'Approve', 'CLAIM', 'c-229'), 'claim');
  assert.strictEqual((await role(id)).json.currentuserrole, 'SHA-Trust');
  dispatched(await act(id, 'Approve', 'CLAIM', 'c-229'), 'claim');
  assert.strictEqual((await role(id)).json.currentuserrole, null);
  assert.match((await role(id)).json.errormessage, /^No Data found/);
});

test('cpdReject goes to the Medical Audit Committee, whose own use case decides it', async () => {
  const id = '2026111810000228';
  await H.request(port, 'POST', '/mock/payer-desk', { caseid: id, desk: 'CPD-Trust', correlationId: 'c-228' });
  dispatched(await act(id, 'cpdReject', 'CLAIM', 'c-228'), 'claim');
  assert.strictEqual((await role(id)).json.currentuserrole, 'Medical Audit Committee');
  const wrongCase = await act(id, 'Reject', 'CLAIM', 'c-228');
  assert.strictEqual(wrongCase.status, 500, 'a wrong use case is Spring 500, as Kajol saw on 13 Nov');
  assert.strictEqual(wrongCase.json.error, 'Internal Server Error');
  dispatched(await act(id, 'Reject', 'Medical Audit Committee', 'c-228'), 'claim');
  assert.match((await role(id)).json.errormessage, /^No Data found/);
});

test('an action the desk does not take, a wrong correlation, or a case at no desk is refused and moves nothing', async () => {
  const id = '2026112010000213';
  await H.request(port, 'POST', '/mock/payer-desk', { caseid: id, desk: 'ACO-Trust', correlationId: 'c-213' });
  assert.strictEqual((await act(id, 'Forward', 'CLAIM', 'c-213')).status, 500);
  const wrong = await act(id, 'Approve', 'CLAIM', 'other');
  assert.strictEqual(wrong.status, 400);
  assert.deepStrictEqual(wrong.json.error, { code: 'Event Meta Log not found for correlationId: other', message: 'Bad request' });
  assert.strictEqual((await role(id)).json.currentuserrole, 'ACO-Trust');
  const none = await act('2026010110000001', 'Approve', 'CLAIM', 'x');
  assert.strictEqual(none.status, 400);
});

test('a pre-auth the engine holds is at PPD-Trust, and Approve there sends 1518 approval to the HIMS', async () => {
  await H.request(port, 'POST', '/mock/scenario', { scenario: 'manual' });
  const header = H.himsHeader();
  const payload = H.himsEncrypt(JSON.stringify(H.preauthBundle()), payerCert, header);
  const sent = await H.request(port, 'POST', '/hcx/v1/preauth/submit', { payload }, auth());
  assert.strictEqual(sent.status, 202);
  await lis.waitFor(1);   // the queued answer carrying the case number
  const c = engine.cases().find(x => x.pendingEvent && x.pendingEvent.correlationId === header['x-hcx-correlation_id']);
  assert.ok(c, 'the engine holds the pre-auth');
  const id = PD.caseId(c.number);
  assert.strictEqual((await role(id)).json.currentuserrole, 'PPD-Trust');
  dispatched(await act(id, 'Approve', 'PREAUTH', header['x-hcx-correlation_id']), 'preauth');
  const got = await lis.waitFor(2);
  const opened = jwe.decrypt(JSON.parse(got[1].body).payload, hims.privatePem);
  assert.strictEqual(got[1].path, '/v1/preauth/on_submit');
  assert.strictEqual(opened.header['x-hcx-correlation_id'], header['x-hcx-correlation_id']);
  assert.strictEqual(opened.header['x-hcx-workflow_id'], '21');
  assert.match((await role(id)).json.errormessage, /^No Data found/);
  await H.request(port, 'POST', '/mock/scenario', { scenario: 'auto' });
});
