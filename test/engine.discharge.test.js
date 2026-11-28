'use strict';
// Workflow 14 (discharge before the claim) as 1518 answers it, 27 Nov 2026 (messages 146536 to 146541).
const test = require('node:test');
const assert = require('node:assert');
const engine = require('../src/engine');
const H = require('./engine.helpers');

function fresh() { engine.reset(); engine.setScenario(null); engine.setOptions({ queuedMs: 0, decisionMs: 0, paymentMs: 0 }); }
const WF = wf => ({ 'x-hcx-workflow_id': wf });

test('a discharge gets one acknowledgement on 261 and the claim after it is still a new claim', () => {
  fresh();
  const p = engine.handle(H.req('preauth/submit', H.bundle()));
  const d = engine.handle(H.req('claim/submit', H.bundle({ preAuthRef: p.caseNumber }), WF('14')));
  assert.strictEqual(d.callbacks.length, 1);
  assert.strictEqual(d.callbacks[0].workflowId, '261');
  assert.strictEqual(d.callbacks[0].hcxStatus, 'response.complete');
  const c = engine.handle(H.req('claim/submit', H.bundle({ preAuthRef: p.caseNumber }), WF('15')));
  assert.ok(!c.findings.some(f => f.refuse), JSON.stringify(c.findings));
  assert.strictEqual(c.callbacks[0].hcxStatus, 'response.partial');
  assert.strictEqual(engine.state.findCase(p.caseNumber).claim.status !== 'approved' || c.callbacks.length > 1, true);
});
