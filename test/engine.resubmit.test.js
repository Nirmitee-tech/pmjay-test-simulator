'use strict';
// Workflow 121 (pre-auth resubmission) as 1518 treats it, 25 and 26 Nov 2026.
const test = require('node:test');
const assert = require('node:assert');
const engine = require('../src/engine');
const H = require('./engine.helpers');

function fresh() { engine.reset(); engine.setScenario(null); engine.setOptions({ queuedMs: 0, decisionMs: 0, paymentMs: 0 }); }
const S = s => ({ 'x-mock-scenario': s });
const WF = (wf, s) => Object.assign({ 'x-hcx-workflow_id': wf }, s ? S(s) : {});

test('121 after a rejection is refused with PAYR-1214 (evidence nhcx_message 146298)', () => {
  fresh();
  const p = engine.handle(H.req('preauth/submit', H.bundle(), S('reject')));
  assert.strictEqual(engine.state.findCase(p.caseNumber).status, 'rejected');
  const r = engine.handle(H.req('preauth/submit', H.bundle({ preAuthRef: p.caseNumber }), WF('121', 'reject')));
  assert.strictEqual(r.callbacks.length, 1);
  assert.strictEqual(r.callbacks[0].hcxStatus, 'response.error');
  assert.strictEqual(r.callbacks[0].error.code, 'PAYR-1214');
  assert.match(r.callbacks[0].error.message, /No previous preauthorization approved record found for the resubmission request/);
});

test('a new pre-auth (12) after a rejection is still accepted on the same case (146291, 146293)', () => {
  fresh();
  const p = engine.handle(H.req('preauth/submit', H.bundle(), S('reject')));
  const again = engine.handle(H.req('preauth/submit', H.bundle(), WF('12', 'reject')));
  assert.ok(!again.findings.some(f => f.refuse), JSON.stringify(again.findings));
  assert.strictEqual(again.caseNumber, p.caseNumber);
});

test('121 on an approved pre-auth is accepted, marked as predicted', () => {
  fresh();
  const p = engine.handle(H.req('preauth/submit', H.bundle(), S('approve')));
  assert.strictEqual(engine.state.findCase(p.caseNumber).status, 'approved');
  const r = engine.handle(H.req('preauth/submit', H.bundle({ preAuthRef: p.caseNumber }), WF('121', 'approve')));
  assert.ok(!r.findings.some(f => f.refuse), JSON.stringify(r.findings));
  assert.ok(r.findings.some(f => f.code === 'PREDICTED' && f.rule === 'resubmit-on-approved'));
  assert.ok(r.callbacks.every(c => c.hcxStatus !== 'response.error'));
});

test('workflow 16 is refused with ERR-PYR-PRE-039 (evidence nhcx_message 146259)', () => {
  fresh();
  const p = engine.handle(H.req('preauth/submit', H.bundle(), S('reject')));
  const r = engine.handle(H.req('preauth/submit', H.bundle({ preAuthRef: p.caseNumber }), WF('16', 'reject')));
  assert.strictEqual(r.callbacks[0].error.code, 'ERR-PYR-PRE-039');
});
