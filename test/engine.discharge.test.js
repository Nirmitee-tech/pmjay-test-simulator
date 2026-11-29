'use strict';
// Workflow 14 (discharge before the claim) as 1518 answers it, 27 Nov 2026 (messages 146536 to 146541), and the
// discharge checks of NHA's "Discharge implementation guideline" (27 Nov 2026, section 7). Each code: the bad bundle
// gets it, the fixed bundle does not.
const test = require('node:test');
const assert = require('node:assert');
const engine = require('../src/engine');
const rules = require('../src/engine/rules');
const H = require('./engine.helpers');

function fresh() { engine.reset(); engine.setScenario(null); engine.setOptions({ queuedMs: 0, decisionMs: 0, paymentMs: 0 }); }
const WF = (wf, extra) => Object.assign({ 'x-hcx-workflow_id': wf }, extra || {});
const { CASES, build } = require('./discharge.cases');
const approved = () => { const p = engine.handle(H.req('preauth/submit', H.bundle())); return p.caseNumber; };
const firstCode = r => (r.findings.find(f => f.refuse) || {}).code;

test('a discharge gets one acknowledgement on 261 and the claim after it is still a new claim', () => {
  fresh();
  const ref = approved();
  const d = engine.handle(H.req('claim/submit', H.discharge({ preAuthRef: ref }), WF('14')));
  assert.strictEqual(d.callbacks.length, 1, JSON.stringify(d.findings));
  assert.strictEqual(d.callbacks[0].workflowId, '261');
  assert.strictEqual(d.callbacks[0].hcxStatus, 'response.complete');
  const cr = d.callbacks[0].bundle.entry.map(e => e.resource).find(r => r.resourceType === 'ClaimResponse');
  assert.ok(cr && !('outcome' in cr), 'the real 261 acknowledgements carry no outcome');
  const c = engine.handle(H.req('claim/submit', H.bundle({ use: 'claim', preAuthRef: ref, consent: true }), WF('16')));
  assert.ok(!c.findings.some(f => f.refuse), JSON.stringify(c.findings));
  assert.strictEqual(c.callbacks[0].hcxStatus, 'response.partial');
});

for (const [code, bad, good, badH, goodH] of CASES) {
  test(`unit: ${code} on the discharge rules, bad bundle refused, fixed bundle passes`, () => {
    fresh();
    const ref = approved();
    const caseRec = engine.state.findCase(ref);
    const ctx = h => ({ caseRec, caseNumber: ref, workflow: '14', userToken: (h || {})['x-hcx-user_token'] != null ? h['x-hcx-user_token'] : null });
    const f = rules.validate(rules.DISCHARGE, build(bad, { preAuthRef: ref }), ctx(badH)).filter(x => x.refuse);
    assert.strictEqual(f[0] && f[0].code, code, JSON.stringify(f));
    assert.ok(!/%s/.test(f[0].message));
    const ok = rules.validate(rules.DISCHARGE, build(good, { preAuthRef: ref }), ctx(goodH)).filter(x => x.refuse);
    assert.deepStrictEqual(ok.map(x => x.code), []);
  });
  test(`engine: ${code} comes back as one response.error on claim/on_submit; the fixed discharge gets 261`, () => {
    fresh();
    const ref = approved();
    const r = engine.handle(H.req('claim/submit', build(bad, { preAuthRef: ref }), WF('14', badH)));
    assert.strictEqual(r.callbacks.length, 1);
    assert.strictEqual(r.callbacks[0].hcxStatus, 'response.error');
    assert.strictEqual(r.callbacks[0].action, 'claim/on_submit');
    assert.strictEqual(r.callbacks[0].error.code, code);
    const g = engine.handle(H.req('claim/submit', build(good, { preAuthRef: ref }), WF('14', goodH)));
    assert.strictEqual(g.callbacks[0].workflowId, '261', JSON.stringify(g.findings));
  });
}

test('case number fills %s in the message', () => {
  fresh();
  const ref = approved();
  const r = engine.handle(H.req('claim/submit', H.discharge({ preAuthRef: ref, dis: ['DTH', 'x'] }), WF('14')));
  assert.strictEqual(r.callbacks[0].error.message, `Invalid discharge stage received for case number ${ref}. Hence the request will not be processed.`);
});

test('PAYR-1375: workflow 14 on preauth/submit is refused; the same pre-auth without it passes', () => {
  fresh();
  const r = engine.handle(H.req('preauth/submit', H.bundle(), WF('14')));
  assert.strictEqual(firstCode(r), 'PAYR-1375');
  assert.strictEqual(r.callbacks[0].error.message, 'Invalid workflow requested. Hence request will not be processed further.');
  assert.strictEqual(firstCode(engine.handle(H.req('preauth/submit', H.bundle()))), undefined);
});

test('PAYR-1376: a claim on workflow 16 with no discharge before it; passes after the discharge', () => {
  fresh();
  const ref = approved();
  const claim = () => H.bundle({ use: 'claim', preAuthRef: ref, consent: true });
  const r = engine.handle(H.req('claim/submit', claim(), WF('16')));
  assert.strictEqual(firstCode(r), 'PAYR-1376');
  assert.strictEqual(r.callbacks[0].error.message, 'No Discharge information received. Hence request will not be processed. Please send discharge information prior to claim submission.');
  engine.handle(H.req('claim/submit', H.discharge({ preAuthRef: ref }), WF('14')));
  assert.strictEqual(firstCode(engine.handle(H.req('claim/submit', claim(), WF('16')))), undefined);
});

test('PAYR-1362 on the claim (workflow 16): LAMA before surgery without LM100; passes with LM100 on a new sequence', () => {
  fresh();
  const ref = approved();
  engine.handle(H.req('claim/submit', H.discharge({ preAuthRef: ref, dis: ['LAMA', 'Before Surgery'], items: [H.line('SG059A'), H.line('LM100', { speciality: 'SG', amount: 1800, strat: 'STRAT006a' })] }), WF('14')));
  const bad = engine.handle(H.req('claim/submit', H.bundle({ use: 'claim', preAuthRef: ref, consent: true, dis: ['LAMA', 'Before Surgery'] }), WF('16')));
  assert.strictEqual(firstCode(bad), 'PAYR-1362');
  const ok = rules.validate(rules.CLAIM, H.bundle({ use: 'claim', preAuthRef: ref, consent: true, dis: ['LAMA', 'Before Surgery'], items: [H.line('SG059A'), H.line('LM100', { speciality: 'SG', amount: 1800, strat: 'STRAT006a' })] }),
    { workflow: '16', discharged: true, caseRec: engine.state.findCase(ref) });
  assert.ok(!ok.some(f => f.code === 'PAYR-1362'), JSON.stringify(ok));
});

test('PAYR-1363 on the claim (workflow 16): no token and no consent answer; passes with either', () => {
  fresh();
  const ref = approved();
  engine.handle(H.req('claim/submit', H.discharge({ preAuthRef: ref }), WF('14')));
  const bad = engine.handle(H.req('claim/submit', H.bundle({ use: 'claim', preAuthRef: ref }), WF('16')));
  assert.strictEqual(firstCode(bad), 'PAYR-1363');
  assert.match(bad.callbacks[0].error.message, new RegExp('^Response for Authentication Consent Questionnaire is missing for case number ' + ref.replace(/\//g, '\\/')));
  const v = (b, t) => rules.validate(rules.CLAIM, b, { workflow: '16', discharged: true, userToken: t }).some(f => f.code === 'PAYR-1363');
  assert.strictEqual(v(H.bundle({ use: 'claim', preAuthRef: ref, consent: true })), false);
  assert.strictEqual(v(H.bundle({ use: 'claim', preAuthRef: ref }), 'aaa.bbb.ccc'), false);
});

test('a discharge with no biometric token and no consent answer is acknowledged: NHA acknowledged 10 such on 27-28 Nov 2026', () => {
  const b = H.discharge({ consent: false });
  assert.ok(!rules.validate(rules.DISCHARGE, b, { workflow: '14' }).some(f => f.code === 'PAYR-1363'));
});
