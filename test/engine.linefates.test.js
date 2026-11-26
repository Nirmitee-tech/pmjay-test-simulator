'use strict';
// 1518's line fates (src/engine/linefates.js), each against the real answer it copies:
// 146344 (A/1675/26, SN063D cancelled beside LM100) and 146290 (A/1672/26, query answer in CQD only, benefit 0).
// The accepting paths (package alone after surgery; answer in productOrService.text) are PREDICTED until a real run.
const test = require('node:test');
const assert = require('node:assert');
const engine = require('../src/engine');
const Fates = require('../src/engine/linefates');
const H = require('./engine.helpers');

function fresh() { engine.reset(); engine.setScenario(null); engine.setOptions({ queuedMs: 0, decisionMs: 0, paymentMs: 0 }); }
const claimOn = (ref, o = {}) => H.bundle(Object.assign({ use: 'claim', preAuthRef: ref, discharged: '2026-11-25T17:27:00+05:30' }, o));
function answer(r) {
  const cr = r.callbacks.at(-1).bundle.entry.map(e => e.resource).find(x => x.resourceType === 'ClaimResponse');
  const status = it => it.adjudication.find(a => a.category.coding[0].code === 'status').reason.coding[0].code;
  const reason = it => it.adjudication.find(a => a.category.coding[0].code === 'reason').reason.coding[0].display;
  const benefit = cr.total.find(t => t.category.coding[0].code === 'benefit').amount.value;
  return { cr, items: cr.item.map(it => ({ status: status(it), reason: reason(it) })), benefit };
}
function approvedPreauth(items) {
  const p = engine.handle(H.req('preauth/submit', H.bundle({ items })));
  assert.strictEqual(engine.state.findCase(p.caseNumber).status, 'approved');
  return p.caseNumber;
}
const sn063d = () => H.line('SN063D', { speciality: 'SN', amount: 1800, strat: 'STRAT006a' });
const lm100 = () => H.line('LM100', { speciality: 'SN', amount: 1800, strat: 'STRAT006a' });

test('146344: SN063D beside LM100 is cancelled and only LM100 is paid', () => {
  fresh();
  const ref = approvedPreauth([sn063d()]);
  const a = answer(engine.handle(H.req('claim/submit', claimOn(ref, { items: [sn063d(), lm100()], dis: ['DAMA', 'After Surgery'] }))));
  assert.deepStrictEqual(a.items.map(i => i.status), ['Cancelled', 'Approved']);
  assert.strictEqual(a.benefit, 1800);
});

test('PREDICTED: DAMA after surgery with the package alone is paid in full', () => {
  fresh();
  const ref = approvedPreauth([sn063d()]);
  const a = answer(engine.handle(H.req('claim/submit', claimOn(ref, { items: [sn063d()], dis: ['DAMA', 'After Surgery'] }))));
  assert.deepStrictEqual(a.items.map(i => i.status), ['Approved']);
  assert.strictEqual(a.benefit, 1800);
});

test('LM100 alone (before surgery) is paid as before', () => {
  fresh();
  const ref = approvedPreauth([sn063d()]);
  const a = answer(engine.handle(H.req('claim/submit', claimOn(ref, { items: [lm100()], dis: ['LAMA', 'Before Surgery'] }))));
  assert.deepStrictEqual(a.items.map(i => i.status), ['Approved']);
  assert.ok(a.benefit > 0);
});

function queriedClaim() {
  const ref = approvedPreauth([sn063d()]);
  engine.setScenario('query');
  engine.handle(H.req('claim/submit', claimOn(ref, { items: [sn063d()] })));
  assert.strictEqual(engine.state.findCase(ref).claim.status, 'queried');
  engine.setScenario(null);
  return ref;
}

test('146290: a query answer in CQD only leaves item 1 Queried, benefit 0', () => {
  fresh();
  const ref = queriedClaim();
  const a = answer(engine.handle(H.req('claim/submit', claimOn(ref, { items: [sn063d()] }), { 'x-hcx-workflow_id': '161' })));
  assert.strictEqual(a.cr.outcome, 'complete');
  assert.deepStrictEqual(a.items.map(i => i.status), ['Queried']);
  assert.strictEqual(a.items[0].reason, Fates.NO_QUERY_ANSWER);
  assert.strictEqual(a.benefit, 0);
});

test('PREDICTED: a query answer in productOrService.text is approved and paid', () => {
  fresh();
  const ref = queriedClaim();
  const it = sn063d();
  it.productOrService.text = 'The operation notes and the signed discharge summary are attached as asked, and the patient left stable after surgery.';
  const a = answer(engine.handle(H.req('claim/submit', claimOn(ref, { items: [it] }), { 'x-hcx-workflow_id': '161' })));
  assert.deepStrictEqual(a.items.map(i => i.status), ['Approved']);
  assert.strictEqual(a.benefit, 1800);
});

test('the desk path keeps the fate: a CQD-only answer approved on the desk still pays 0', () => {
  fresh();
  const ref = queriedClaim();
  const r = engine.handle(H.req('claim/submit', claimOn(ref, { items: [sn063d()] }), { 'x-hcx-workflow_id': '161', 'x-mock-scenario': 'pending' }));
  assert.ok(r.pending);
  const a = answer(engine.desk({ caseNumber: ref, decision: 'approve' }));
  assert.deepStrictEqual(a.items.map(i => i.status), ['Queried']);
  assert.strictEqual(a.benefit, 0);
});
