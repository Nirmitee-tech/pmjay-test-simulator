'use strict';
// examples/lanes.sh: every lane starts with the settings written in the env file, values with spaces and JSON intact.
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'examples', 'lanes.sh');
const CLEAN = Object.fromEntries(Object.entries(process.env)
  .filter(([k]) => !k.startsWith('PMJAY_') && !['LANES', 'BASE_PORT', 'HIMS_HOST', 'HIMS_BASE_PORT', 'LANES_ENV', 'LANES_DATA_DIR'].includes(k)));

function envOf(fileText, extra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lanes-'));
  const file = path.join(dir, 'lanes.local.env');
  fs.writeFileSync(file, fileText);
  const out = execFileSync('bash', [SCRIPT, 'env'], { env: Object.assign({}, CLEAN, { LANES_ENV: file }, extra || {}), encoding: 'utf8' });
  const lanes = {}; let cur = null;
  for (const line of out.split('\n')) {
    const m = /^(w\d+):$/.exec(line); if (m) { cur = lanes[m[1]] = {}; continue; }
    const kv = /^ {2}([A-Z_]+)=(.*)$/.exec(line); if (kv && cur) cur[kv[1]] = kv[2];
  }
  return lanes;
}

const FILE = [
  '# a comment',
  'LANES="1 3"', 'BASE_PORT=9400', 'HIMS_HOST=10.0.0.5', 'HIMS_BASE_PORT=8100',
  'PMJAY_PROVIDER_NAME="Test Hospital One"',
  `PMJAY_PARTICIPANT_NAMES='{"1000003315@hcx":"ADITYA BIRLA HEALTH INSURANCE"}'`,
  'PMJAY_POLICY_HOLDERS=MobileNo:9000000000,MobileNo:9000000001',
  'PMJAY_DECISION_DELAY_MS=', '',
].join('\n');

test('unit: lanes.sh env gives each lane its port, data dir and callback, and the shared settings verbatim', () => {
  const l = envOf(FILE);
  assert.deepStrictEqual(Object.keys(l), ['w1', 'w3']);
  assert.strictEqual(l.w3.PMJAY_PORT, '9403');
  assert.strictEqual(l.w3.PMJAY_CALLBACK_BASE, 'http://10.0.0.5:8103');
  assert.strictEqual(l.w1.PMJAY_DATA_DIR, path.join(ROOT, 'data', 'lanes', 'w1'));
  assert.strictEqual(l.w1.PMJAY_PROVIDER_NAME, 'Test Hospital One');
  assert.deepStrictEqual(JSON.parse(l.w1.PMJAY_PARTICIPANT_NAMES), { '1000003315@hcx': 'ADITYA BIRLA HEALTH INSURANCE' });
  assert.strictEqual(l.w1.PMJAY_POLICY_HOLDERS, 'MobileNo:9000000000,MobileNo:9000000001');
  assert.ok(!('PMJAY_DECISION_DELAY_MS' in l.w1), 'an empty setting is left to the simulator default');
});

test('unit: a setting on the command line wins over the env file', () => {
  const l = envOf(FILE, { LANES: '2', PMJAY_PROVIDER_NAME: 'Other' });
  assert.deepStrictEqual(Object.keys(l), ['w2']);
  assert.strictEqual(l.w2.PMJAY_PROVIDER_NAME, 'Other');
});

test('integration: a lane started by lanes.sh answers with the payer name (a value with spaces) and the policy file from the env file', async () => {
  const port = 9390 + Math.floor(Math.random() * 9);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lanes-'));
  const file = path.join(dir, 'lanes.local.env');
  const policies = path.join(dir, 'policies.json');
  fs.writeFileSync(policies, JSON.stringify({ 'MobileNo:9000000002': [{ sno: '1', payerid: '1000003315@hcx', productname: 'Test Policy',
    memberid: 'M1', mobilenumber: '9000000002', abhanumber: '', processingid: '1000003315@hcx' }] }));
  fs.writeFileSync(file, FILE.replace('LANES="1 3"', 'LANES=1').replace('BASE_PORT=9400', `BASE_PORT=${port - 1}`)
    + `PMJAY_POLICIES="${policies}"\nPMJAY_PAYER_NAME="Test Payer Name"\n`);
  const env = Object.assign({}, CLEAN, { LANES_ENV: file, LANES_DATA_DIR: path.join(dir, 'data') });
  try {
    execFileSync('bash', [SCRIPT, 'start'], { env, encoding: 'utf8' });
    const post = (p, b) => fetch(`http://localhost:${port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(b) }).then(r => r.json());
    const who = await post('/participant/search', { participant_code: '1518@hcx' });
    assert.strictEqual(who.participant_name, 'Test Payer Name', JSON.stringify(who).slice(0, 300));
    const rows = await post('/participant/get/policies', { identifiertype: 'MobileNo', identifiervalue: '9000000002' });
    assert.deepStrictEqual(rows.map(r => r.productname), ['Test Policy']);
  } finally {
    execFileSync('bash', [SCRIPT, 'stop'], { env, encoding: 'utf8' });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
