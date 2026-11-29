'use strict';
// Bad and fixed discharges (workflow 14), one per code of NHA's discharge guideline (27 Nov 2026), shared by the
// engine and server tests. No personal data: the sandbox member SBXSTG269 or synthetic ids only.
const H = require('./engine.helpers');
const claimItem = (b, fn) => { fn(b.entry[0].resource.item[0]); return b; };
// [code, bad discharge, fixed discharge, extra headers for bad, extra headers for fixed]
const L = (code, o) => H.line(code, o);
const CASES = [
  ['PAYR-1102', { member: 'X!' }, {}],
  ['PAYR-1344', { items: [] }, {}],
  ['PAYR-1361', b => claimItem(H.discharge(b), i => { i.sequence = 0; }), {}],
  ['PAYR-1360', { items: [L('XX999')] }, {}],
  ['PAYR-1351', { items: [L('SG059A', { speciality: 'ZZ' })] }, {}],
  ['PAYR-1349', { items: [L('SG059A', { quantity: 0 })] }, {}],
  ['PAYR-1350', b => claimItem(H.discharge(b), i => { i.net.value = -1; }), {}],
  ['PAYR-1324', { dis: ['DTH', 'Sometime'] }, {}],
  ['PAYR-1325', { admitted: 'NA' }, {}],
  ['PAYR-1327', { admitted: '16/11/2026 09:00' }, {}],
  ['PAYR-1326', { discharged: 'NA' }, {}],
  ['PAYR-1328', { discharged: '18-11-2026 12:00' }, {}],
  ['PAYR-1329', { registered: null }, {}],
  ['PAYR-1330', { registered: '16/11/2026' }, {}],
  ['PAYR-1357', { discharged: '2026-11-15T09:00:00+05:30' }, {}],
  ['PAYR-1358', { registered: '2026-11-25T09:00:00+05:30' }, {}],
  ['PAYR-1318', { items: [L('IMP0129', { speciality: 'SB' })] }, {}],
  ['PAYR-1362', { dis: ['LAMA', 'Before Surgery'] }, { dis: ['LAMA', 'Before Surgery'], items: [L('SG059A'), L('LM100', { speciality: 'SG', amount: 1800, strat: 'STRAT006a' })] }],
  // LM100 on sequence 1, which the pre-auth's SG059A already used
  ['PAYR-1362', { dis: ['DAMA', 'During Surgery'], items: [L('LM100', { speciality: 'SG', amount: 1800, strat: 'STRAT006a' })] }, { dis: ['DAMA', 'During Surgery'], items: [L('SG059A'), L('LM100', { speciality: 'SG', amount: 1800, strat: 'STRAT006a' })] }],
  ['PAYR-1366', {}, {}, { 'x-hcx-user_token': 'not-a-token' }, { 'x-hcx-user_token': 'aaa.bbb.ccc' }],
  ['PAYR-1363', { consent: false }, { consent: false }, {}, { 'x-hcx-user_token': 'aaa.bbb.ccc' }],
];
// o carries preAuthRef and, over the server, the admission and member of the pre-auth
const build = (spec, o) => typeof spec === 'function' ? spec(o) : H.discharge(Object.assign({}, o, spec));

module.exports = { CASES, build };

