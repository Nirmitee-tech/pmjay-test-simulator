'use strict';
// Every check 1518@hcx was seen to make, one rule each, with the message text copied from real sandbox traffic
// (sender 1518@hcx, error message text) and the source of the rule. Read-only query run 24 Nov 2026.
//
// "observed" lists the actions 1518 refused it on. "actions" is where the mock applies it. Where they differ the
// rule says why; that wider use is a prediction, not something 1518 was seen to do.
//
// Order: 1518 answers one error at a time, and in which order it checks is not known. The mock reports the first
// refusing rule in this list order (policy, member, line shape, plan rules, case state, documents, dates, money).
const B = require('./bundle');
const plan = require('./plan.json');
const state = require('./state');

const PMJAY_POLICY = 'PMJAY/HP/S/G';
const pkg = code => (code && plan.packages[code]) || null;
const yes = (p, k) => !!p && String((p.rules || {})[k] || '').trim().toUpperCase() === 'Y';
const conservative = p => !!p && /^(conservative|medical)$/i.test(String((p.rules || {}).ProcedureType || '').trim());
const packageLines = items => items.filter(i => i.code && !i.isImplant);
const money = n => Number(n || 0).toLocaleString('en-IN');

const COVER = 'coverageeligibility/check';
const PLAN = 'insuranceplan/request';
const PREAUTH = 'preauth/submit';
const CLAIM = 'claim/submit';
// The discharge: claim/submit with workflow 14, answered on claim/on_submit workflow 261. Its own action name here so
// the discharge checks of NHA's "Discharge implementation guideline" (27 Nov 2026, section 7) run only on it.
const DISCHARGE = 'discharge';
const GUIDE = "NHA Discharge implementation guideline (27 Nov 2026), section 7";
const caseNo = ctx => ctx.caseNumber || (ctx.caseRec && ctx.caseRec.number) || B.admissionId(ctx.bundle) || '';
const isNA = v => v == null || String(v).trim() === '' || /^n\/?a$/i.test(String(v).trim());
// PREDICTED from the guideline, not seen in real traffic: "expected date-time format" is read as an ISO date or FHIR
// dateTime that parses (the HIMS sends 2026-11-17T07:08:43+05:30, fixture lama-claim).
const goodDate = v => /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/.test(String(v).trim()) && B.toMs(v) != null;
const STAGES = ['after surgery', 'before surgery', 'during surgery'];
// PREDICTED: the plan flag AllowedAdmissionBeforeRegistrationInDays is 5 in the 1518 plan as read in PLAN-FLAGS 2.22;
// the mock's plan.json does not carry it, so the number is kept here.
const REGISTRATION_MAX_DAYS = 5;
const LM100_TEXT = n => `No procedure with code LM100 received with 'Requested' status for case number ${n}. Please try again with valid data. For PMJAY claims, if case comes under LAMA/DAMA scenario with beneficiary being discharged before surgery or during surgery, procedure with code LM100 is mandatory. Only this procedure code will be accepted for LAMA/DAMA case, and all other previous preauthorization approved items will get disqualified for the claim submission.`;
// PAYR-1363: neither a biometric user token nor the Authentication Consent Questionnaire answer. PREDICTED, not seen in
// real traffic: how the answer is recognised. The plan's questionnaire id is not known to the mock, so any
// QuestionnaireResponse whose questionnaire, title or item text names "Authentication Consent" counts.
const CONSENT_TEXT = n => `Response for Authentication Consent Questionnaire is missing for case number ${n}. This must be sent if the biometric authentication for patient is not available during discharge. For new claim request, either biometric authentication for patient during discharge, or response for Authentication Consent questionnaire must be sent. Please check/update the insurance plan for the policy for the details of the questionnaire.`;
function hasConsentAnswer(bundle) {
  return B.resources(bundle, 'QuestionnaireResponse').some(q => /authentication\s*consent/i.test(JSON.stringify([q.questionnaire, q.title, (q.item || []).map(i => i.text)])));
}
function consentProblem(ctx) {
  if (ctx.userToken != null && String(ctx.userToken).trim() !== '') return [];
  if (hasConsentAnswer(ctx.bundle)) return [];
  return [{ path: 'QuestionnaireResponse', message: CONSENT_TEXT(caseNo(ctx)) }];
}
function lamaBeforeOrDuring(bundle) {
  const d = B.discharge(bundle);
  return !!d && /^(LAMA|DAMA)$/i.test(d.type || '') && /^(before|during) surgery$/i.test(String(d.stage || '').trim());
}
function lm100Problem(ctx) {
  if (!lamaBeforeOrDuring(ctx.bundle)) return [];
  const lm = ctx.items.find(i => i.code === 'LM100');
  // PREDICTED: the bundle has no item status, so a line that is present counts as Requested.
  if (!lm) return [{ path: 'Claim.item', message: LM100_TEXT(caseNo(ctx)) }];
  const used = ((ctx.caseRec && ctx.caseRec.packages) || []).map(p => p.sequence).filter(x => x != null);
  if (used.includes(lm.sequence)) return [{ path: `item[${lm.index}].sequence`, message: LM100_TEXT(caseNo(ctx)) }];
  return [];
}

const RULES = [
  {
    id: 'discharge-workflow', code: 'PAYR-1375', actions: [PREAUTH], observed: [],
    // PREDICTED from the guideline, not seen in real traffic: the discharge is routed by workflow 14 on claim/submit,
    // so the one wrong-workflow case the mock can tell apart is workflow 14 sent to preauth/submit.
    source: GUIDE + ', row 1; predicted',
    check(ctx) {
      if (ctx.workflow !== '14') return [];
      return [{ path: 'x-hcx-workflow_id', message: 'Invalid workflow requested. Hence request will not be processed further.' }];
    },
  },
  {
    id: 'claim-needs-discharge', code: 'PAYR-1376', actions: [CLAIM], observed: [CLAIM],
    // Seen in the lab on a claim on workflow 16 sent with no discharge (workflow 14) before it. Only workflow 16 is
    // checked: older callers that send no workflow id are left as they were.
    source: 'real sandbox traffic (lab, claim on workflow 16 without a prior discharge); chat 5 Nov 2026, five teams',
    check(ctx) {
      if (ctx.workflow !== '16' || ctx.discharged) return [];
      return [{ path: 'x-hcx-workflow_id', message: 'No Discharge information received. Hence request will not be processed. Please send discharge information prior to claim submission.' }];
    },
  },
  {
    id: 'claim-consent-or-biometric', code: 'PAYR-1363', actions: [CLAIM], observed: [CLAIM],
    // Only on workflow 16, as for PAYR-1376.
    source: 'real sandbox traffic, seen once in real traffic, 28 Nov 2026 (lab)',
    check(ctx) { return ctx.workflow === '16' ? consentProblem(ctx) : []; },
  },
  {
    id: 'lama-dama-lm100-claim', code: 'PAYR-1362', actions: [CLAIM], observed: [CLAIM],
    // Seen in the lab on a LAMA claim without LM100. Only on workflow 16, as for PAYR-1376, so headerless callers keep
    // their old answers.
    source: 'real sandbox traffic (lab, LAMA claim without LM100); ' + GUIDE + ', rows 19 and 20',
    check(ctx) { return ctx.workflow === '16' ? lm100Problem(ctx) : []; },
  },
  {
    id: 'discharge-beneficiary', code: 'PAYR-1102', actions: [DISCHARGE], observed: [],
    // PREDICTED: "configured beneficiary identifier validation" is not published; the mock asks for 6 to 30 letters,
    // digits or hyphens (SBXSTG269 passes).
    source: GUIDE + ', row 2; predicted',
    check(ctx) {
      const m = B.member(ctx.bundle);
      if (!m || !/^[A-Za-z0-9-]{6,30}$/.test(m)) return [{ path: 'Coverage.subscriberId', message: 'Invalid PMJAY ID requested. Please try again with a valid id.' }];
      return [];
    },
  },
  {
    id: 'discharge-items', code: 'PAYR-1344', actions: [DISCHARGE], observed: [],
    source: GUIDE + ', row 3',
    check(ctx) { return ctx.items.length ? [] : [{ path: 'Claim.item', message: 'No details found for the requested procedures in the system.' }]; },
  },
  {
    id: 'discharge-item-sequence', code: 'PAYR-1361', actions: [DISCHARGE], observed: [],
    source: GUIDE + ', row 4',
    check(ctx) {
      const i = ctx.items.find(x => !(typeof x.rawSequence === 'number' && Number.isInteger(x.rawSequence) && x.rawSequence >= 1));
      if (i) return [{ path: `item[${i.index}].sequence`, message: `Invalid item sequence received as ${i.rawSequence == null ? 'null' : i.rawSequence} for case number ${caseNo(ctx)}. Please try again with valid data.` }];
      return [];
    },
  },
  {
    id: 'discharge-item-code', code: 'PAYR-1360', actions: [DISCHARGE], observed: [],
    // PREDICTED: "configured code validation" read as a package code in the plan, or an implant code the plan lists.
    source: GUIDE + ', row 5; plan.json packages; predicted',
    check(ctx) {
      const implants = new Set();
      for (const p of Object.values(plan.packages)) for (const x of p.implants || []) implants.add(x.code);
      const i = ctx.items.find(x => !x.code || !(pkg(x.code) || implants.has(x.code)));
      if (i) return [{ path: `item[${i.index}].productOrService`, message: `Invalid item code received as ${i.code || 'null'} for item sequence ${i.sequence} case number ${caseNo(ctx)}. Please try again with valid data.` }];
      return [];
    },
  },
  {
    id: 'discharge-speciality', code: 'PAYR-1351', actions: [DISCHARGE], observed: [],
    // PREDICTED: valid means one of the specialities the plan lists for that package; an implant line needs one present.
    source: GUIDE + ', row 6; plan.json specialities; predicted',
    check(ctx) {
      for (const i of ctx.items) {
        const p = pkg(i.code);
        const allowed = p ? (p.specialities && p.specialities.length ? p.specialities : [p.speciality]) : null;
        if (!i.speciality || (allowed && !allowed.includes(i.speciality)))
          return [{ path: `item[${i.index}].category`, message: `Invalid speciality code received as ${i.speciality || 'null'} for procedure ${i.code} for case number ${caseNo(ctx)}. Please try again with valid data.` }];
      }
      return [];
    },
  },
  {
    id: 'discharge-quantity', code: 'PAYR-1349', actions: [DISCHARGE], observed: [],
    source: GUIDE + ', row 7',
    check(ctx) {
      const i = ctx.items.find(x => !(typeof x.quantity === 'number' && x.quantity > 0));
      if (i) return [{ path: `item[${i.index}].quantity`, message: `Invalid procedure quantity received as ${i.quantity == null ? 'null' : i.quantity} for procedure ${i.code} for case number ${caseNo(ctx)}. Please try again with valid data.` }];
      return [];
    },
  },
  {
    id: 'discharge-net', code: 'PAYR-1350', actions: [DISCHARGE], observed: [],
    source: GUIDE + ', row 8',
    check(ctx) {
      const i = ctx.items.find(x => !(typeof x.net === 'number' && x.net >= 0));
      if (i) return [{ path: `item[${i.index}].net`, message: `Invalid procedure net amount received as INR ${i.net == null ? 'null' : i.net} for procedure ${i.code} for case number ${caseNo(ctx)}. Please try again with valid data.` }];
      return [];
    },
  },
  {
    id: 'discharge-stage', code: 'PAYR-1324', actions: [DISCHARGE], observed: [],
    // The stage is the valueString of supportingInfo category DIS (fixtures lama-claim, dama-claim, death-*). Matched
    // without regard to case: the HIMS sends "Before Surgery", the guideline writes "Before surgery".
    source: GUIDE + ', row 9; fixtures lama-claim, dama-claim',
    check(ctx) {
      const d = B.discharge(ctx.bundle);
      if (!d || !STAGES.includes(String(d.stage || '').trim().toLowerCase())) return [{ path: 'Claim.supportingInfo[DIS]', message: `Invalid discharge stage received for case number ${caseNo(ctx)}. Hence the request will not be processed.` }];
      return [];
    },
  },
  {
    id: 'discharge-admission-date', code: 'PAYR-1325', actions: [DISCHARGE], observed: [],
    source: GUIDE + ', row 10',
    check(ctx) { return isNA(B.dates(ctx.bundle).admission) ? [{ path: 'Claim.supportingInfo[ADDD]', message: `Invalid admission date received for case number ${caseNo(ctx)}. Hence the request will not be processed.` }] : []; },
  },
  {
    id: 'discharge-admission-format', code: 'PAYR-1327', actions: [DISCHARGE], observed: [],
    source: GUIDE + ', row 11; format predicted',
    check(ctx) { const v = B.dates(ctx.bundle).admission; return !isNA(v) && !goodDate(v) ? [{ path: 'Claim.supportingInfo[ADDD]', message: `Invalid admission date format received for case number ${caseNo(ctx)}. Hence the request will not be processed.` }] : []; },
  },
  {
    id: 'discharge-discharge-date', code: 'PAYR-1326', actions: [DISCHARGE], observed: [],
    source: GUIDE + ', row 12',
    check(ctx) { return isNA(B.dates(ctx.bundle).discharge) ? [{ path: 'Claim.supportingInfo[DSDE]', message: `Invalid discharge date received for case number ${caseNo(ctx)}. Hence the request will not be processed.` }] : []; },
  },
  {
    id: 'discharge-discharge-format', code: 'PAYR-1328', actions: [DISCHARGE], observed: [],
    source: GUIDE + ', row 13; format predicted',
    check(ctx) { const v = B.dates(ctx.bundle).discharge; return !isNA(v) && !goodDate(v) ? [{ path: 'Claim.supportingInfo[DSDE]', message: `Invalid discharge date format received for case number ${caseNo(ctx)}. Hence the request will not be processed.` }] : []; },
  },
  {
    id: 'discharge-registration-date', code: 'PAYR-1329', actions: [DISCHARGE], observed: [],
    // PREDICTED from the guideline, not seen in real traffic: the registration date is read from supportingInfo
    // OTH/EDT only (B.registration), with no fallback, since the guideline makes it mandatory.
    source: GUIDE + ', row 14; EDT per PLAN-FLAGS 2.22; predicted',
    check(ctx) { return isNA(B.registration(ctx.bundle)) ? [{ path: 'Claim.supportingInfo[EDT]', message: `Invalid registration date received for case number ${caseNo(ctx)}. Hence the request will not be processed.` }] : []; },
  },
  {
    id: 'discharge-registration-format', code: 'PAYR-1330', actions: [DISCHARGE], observed: [],
    source: GUIDE + ', row 15; format predicted',
    check(ctx) { const v = B.registration(ctx.bundle); return !isNA(v) && !goodDate(v) ? [{ path: 'Claim.supportingInfo[EDT]', message: `Invalid registration date format received for case number ${caseNo(ctx)}. Hence the request will not be processed.` }] : []; },
  },
  {
    id: 'plan-request-policy', code: 'PAYR-1402', actions: [PLAN], observed: [PLAN],
    source: 'fixture error-payr-1402-requested-policy-100217-found-not-be-ass (12 Nov 2026)',
    check(ctx) {
      const t = B.task(ctx.bundle);
      const pol = t && t.inputs.policyNumber;
      if (pol && pol !== PMJAY_POLICY) return [{ path: 'Task.input[policyNumber]', message: `Requested policy ${pol} found not be associated with any payer for insurance plan request. Hence request will not be processed.` }];
      return [];
    },
  },
  {
    id: 'cover-no-pmjay-policy', code: 'HBP0006', actions: [COVER], observed: [COVER],
    source: 'fixture error-hbp0006-no-data-configured-for-the-given-payer (16 Nov 2026)',
    check(ctx) {
      const pols = B.policies(ctx.bundle);
      if (!pols.includes(PMJAY_POLICY)) return [{ path: 'Coverage.identifier', message: 'No data configured for the given payer.' }];
      return [];
    },
  },
  {
    id: 'policy-not-listed', code: 'PAYR-1250', actions: [PREAUTH, CLAIM], observed: [PREAUTH],
    // Applied to the claim too: a claim carries the same Coverage, and 1518 has not been sent one with 100217 to see.
    source: 'real sandbox traffic (9 Nov) and 13 Nov',
    check(ctx) {
      const bad = B.policies(ctx.bundle).find(p => p !== PMJAY_POLICY);
      if (bad) return [{ path: 'Coverage.identifier', message: `Requested policy ${bad} is not listed. Please try again with valid policy code.` }];
      return [];
    },
  },
  {
    id: 'member-not-covered', code: 'PAYR-1123', actions: [COVER], observed: [COVER],
    // 1518 sent this on 20 Nov to to every team (an NHA-side window,). The mock uses the
    // same words for a member it does not hold, which is what the text says; that 1518 checks exactly this is not proven.
    source: 'fixture error-payr-1123-beneficiary-is-not-a-covered-member-for (20 Nov 2026), message text',
    check(ctx) {
      const m = B.member(ctx.bundle);
      if (!m || !state.get().members[m]) return [{ path: 'Coverage.subscriberId', message: 'Beneficiary is not a covered member for requested payer. Please enroll beneficiary for applicable policy of requested payer and try again.' }];
      return [];
    },
  },
  {
    id: 'speciality-null', code: 'PAYR-1114', actions: [COVER, PREAUTH, CLAIM], observed: [COVER],
    // On pre-auth and claim by prediction: the message names the plan's speciality per item, and every pre-auth
    // and claim 1518 accepted carried it.
    source: 'real sandbox traffic (9 Nov 2026)',
    check(ctx) {
      const out = [];
      for (const i of ctx.items) if (i.code && !i.speciality)
        out.push({ path: `item[${i.index}].category`, message: `Invalid speciality code received as null for item ${i.code}. Please try again with valid data. Speciality code is available as the code of the category for specific cost of plan in isurance plan.` });
      return out;
    },
  },
  {
    id: 'quantity', code: 'PAYR-1045', actions: [COVER, PREAUTH, CLAIM], observed: [COVER],
    // Checks a whole number of 1 or more. A JSON 1.0 cannot be told from 1 once parsed, so the decimal case the
    // message mentions is only caught when the server passes the raw text (ctx.raw).
    source: 'real sandbox traffic (9 Nov 2026)',
    check(ctx) {
      const out = [];
      const msg = 'Invalid quantity received for item. Hence request will not be processed further. Please ensure value of quantity is a number, and not a decimal value. For example: valid quantity value should be 1, and 1.0 will be considered as invalid.';
      for (const i of ctx.items) {
        if (!i.code) continue;
        if (!i.hasQuantity || typeof i.quantity !== 'number' || !Number.isInteger(i.quantity) || i.quantity < 1) out.push({ path: `item[${i.index}].quantity`, message: msg });
      }
      if (!out.length && typeof ctx.raw === 'string' && /"quantity"\s*:\s*\{[^}]*"value"\s*:\s*\d+\.\d+/.test(ctx.raw)) out.push({ path: 'item.quantity', message: msg });
      return out;
    },
  },
  {
    id: 'implant-missing', code: 'PAYR-1111', actions: [COVER, PREAUTH], observed: [COVER],
    // On the pre-auth by prediction: the HIMS's own guard (the reference HIMS ImplantApplicable) blocks it there too,
    // and 1518 accepted SB017A with IMP0129 as its own line (17 Nov, fixture implant-preauth).
    source: 'real sandbox traffic (9 Nov 2026), plan ImplantApplicable',
    check(ctx) {
      const out = [];
      const implants = ctx.items.filter(i => i.isImplant).map(i => i.code);
      for (const l of packageLines(ctx.items)) {
        const p = pkg(l.code);
        if (!yes(p, 'ImplantApplicable')) continue;
        const allowed = (p.implants || []).map(x => x.code);
        if (!implants.some(c => allowed.includes(c)))
          out.push({ path: `item[${l.index}]`, message: `Implant is applicable for procedure code ${l.code}, but no implant has been requested. If implant is allowed for a given procedure, it is mandatory to add applicable implants in the requested item list, if the parent procedure is requested. Kindly refer to the insurance plan to get the applicable implants for a given procedure.` });
      }
      return out;
    },
  },
  {
    id: 'stratification-missing', code: 'PAYR-1111', actions: [COVER, PREAUTH], observed: [COVER],
    // On the pre-auth by prediction, as for the implant. On the claim 1518 answered the same gap on LM100 with
    // PAYR-1323 instead (fixture error-payr-1323-insufficient-wallet-balance-hence-the-r), so the claim has its own rule below.
    source: 'real sandbox traffic (12 Nov 2026), plan StratificationAllowed',
    check(ctx) {
      const out = [];
      for (const l of packageLines(ctx.items)) {
        const p = pkg(l.code);
        if (yes(p, 'StratificationAllowed') && !l.strat.length)
          out.push({ path: `item[${l.index}].modifier`, message: `Stratification is allowed for procedure ${l.code}. But no stratification received.` });
      }
      return out;
    },
  },
  {
    id: 'resubmit-needs-approval', code: 'PAYR-1214', actions: [PREAUTH], observed: [PREAUTH],
    // Workflow 121 (pre-auth resubmission) on a case 1518 has not approved. Seen on 25 Nov 2026 after a rejection at PPD:
    // nhcx_message 146297 out, 146298 back (case 2026112310000074, A/1551/26). The case number in 1518's message is cut
    // short to 14 digits in the stored text; the mock names the full number.
    source: 'real sandbox traffic (25 Nov 2026, nhcx_message 146298)',
    check(ctx) {
      if (ctx.workflow !== '121') return [];
      const c = ctx.caseRec;
      if (c && c.status === 'approved') return [];
      return [{ path: 'Claim.related', message: `No previous preauthorization approved record found for the resubmission request for case number ${c ? c.number : ''}. Please initiate a new preauthorization.` }];
    },
  },
  {
    id: 'resubmit-workflow-16', code: 'ERR-PYR-PRE-039', actions: [PREAUTH], observed: [PREAUTH],
    // Workflow 16 on the rejected request's correlation, 25 Nov 2026: nhcx_message 146258 out, 146259 back.
    source: 'real sandbox traffic (25 Nov 2026, nhcx_message 146259)',
    check(ctx) {
      if (ctx.workflow !== '16') return [];
      return [{ path: 'x-hcx-workflow_id', message: 'Invalid workflow id received. Please try again with correct workflow id.' }];
    },
  },
  {
    id: 'one-open-preauth', code: 'PAYR-1238', actions: [PREAUTH], observed: [PREAUTH],
    source: 'real sandbox traffic (9 Nov) and the 18 Nov refusal naming case 2026111890000009',
    check(ctx) {
      if (ctx.kind !== 'new') return [];
      const m = B.member(ctx.bundle);
      const open = m && state.openPreauthFor(m, B.admissionId(ctx.bundle));
      if (open) return [{ path: 'Claim.insurance', message: `Beneficiary is having an active preauthorization request at this hospital with reference number ${open.number}. Hence the request will not be processed. Kindly cancel the active preauthorization request or raise a claim to proceed with current preauthorization.` }];
      return [];
    },
  },
  {
    id: 'active-event', code: 'PAYR-1372', actions: [PREAUTH, CLAIM], observed: [CLAIM],
    // On an enhancement by prediction: the text says no new event is accepted for the case.
    source: 'fixture error-payr-1372-active-event-found-with-correlation-id-c (16 Nov 2026)',
    check(ctx) {
      const c = ctx.caseRec;
      if (!c || !c.pendingEvent) return [];
      if (ctx.action === PREAUTH && ctx.kind !== 'enhancement') return [];
      return [{ path: 'Claim', message: `Active event found with correlation id ${c.pendingEvent.correlationId} for case number ${c.admission || c.number} which is awaiting process completion by payer / awaiting response from provider. No new event will be accepted for requested case until previous event is closed.` }];
    },
  },
  {
    id: 'erroneous-too-early', code: 'PAYR-1372', actions: [CLAIM], observed: [],
    // Not seen from 1518 by us. NHA guidance to integrators, 16 Oct to 5 Nov 2026, as recorded in
    // the reference HIMS code: raise the erroneous claim only after the second payment notice, or it is refused 1372.
    source: 'the reference HIMS code summary (NHA guidance to integrators, 16 Oct to 5 Nov 2026)',
    check(ctx) {
      const c = ctx.caseRec;
      if (ctx.kind !== 'erroneous' || !c) return [];
      if (c.paymentNotices >= 2) return [];
      return [{ path: 'Claim', message: `Active event found with correlation id ${c.lastCorrelationId || ''} for case number ${c.admission || c.number} which is awaiting process completion by payer / awaiting response from provider. No new event will be accepted for requested case until previous event is closed.` }];
    },
  },
  {
    id: 'enhancement-not-allowed', code: 'PAYR-1245', actions: [PREAUTH], observed: [PREAUTH],
    source: 'fixture error-payr-1245-enhancement-is-not-applicable-on-the-pre (10 Nov 2026, top-up on SB017A, plan EnhancementAllowed N)',
    check(ctx) {
      if (ctx.kind !== 'enhancement' || !ctx.caseRec) return [];
      const blocked = ctx.caseRec.packages.find(p => p.code && !/^IMP/i.test(p.code) && pkg(p.code) && !yes(pkg(p.code), 'EnhancementAllowed'));
      if (blocked) return [{ path: 'Claim.item', message: 'Enhancement is not applicable on the previous approved packages. Hence enhancement request will not be accepted.' }];
      return [];
    },
  },
  {
    id: 'second-conservative', code: 'PAYR-1245', actions: [PREAUTH], observed: [PREAUTH],
    source: 'fixture error-payr-1245-only-one-conservative-procedure-can-be-b (16 Nov 2026, MG062A added to SN063D); plan ProcedureType',
    check(ctx) {
      const codes = new Set();
      for (const l of packageLines(ctx.items)) if (conservative(pkg(l.code))) codes.add(l.code);
      if (ctx.caseRec && ctx.kind === 'enhancement') for (const p of ctx.caseRec.packages) if (conservative(pkg(p.code))) codes.add(p.code);
      if (codes.size > 1) return [{ path: 'Claim.item', message: `Only one conservative procedure can be booked for a case, but received request for ${codes.size} conservative procedures.` }];
      return [];
    },
  },
  {
    id: 'newborn-document-list', code: 'PAYR-1263', actions: [PREAUTH], observed: [PREAUTH],
    // The one change that cleared it on 20 Nov: no informationSequence on the package line. Other causes of the
    // same text (a missing proof of birth, for example) were not isolated and are not checked.
    source: 'real sandbox traffic (17 to 20 Nov 2026); the reference HIMS',
    check(ctx) {
      if (!B.isNewborn(ctx.bundle)) return [];
      const l = packageLines(ctx.items).find(i => i.informationSequence && i.informationSequence.length);
      if (l) return [{ path: `item[${l.index}].informationSequence`, message: 'Documents are mandatory for the new born beneficiary' }];
      return [];
    },
  },
  {
    id: 'attachment-base64', code: 'PAYR-1008', actions: [PREAUTH, CLAIM], observed: [CLAIM],
    // What the payloads show (19 Nov backup, claims real sandbox traffic, 10 Nov): the PDFs were not the cause. Adding an
    // xref table (out-1fefeef6) changed nothing; the claim passed when the last document's supportingInfo category
    // went from HDS to ATT (fixture error-payr-1008-invalid-base64-value-received-in-attachm refused, real sandbox traffic accepted, no other change). Across all 1518 answers, accepted
    // bundles carried document categories ATT and INV only; refused ones also DIA, MB, HDS. DOB is allowed for the
    // newborn's proof of birth (the reference HIMS, accepted 20 Nov). So the mock refuses a document that is not under ATT,
    // INV or DOB, has no inline data, or is not valid base64. Which item 1518 names first was not consistent; the
    // mock names the first one. An earlier guess ("real PDFs with an xref table") is not what fixed it.
    // On the pre-auth by prediction: pre-auths carry the same documents.
    source: 'fixture error-payr-1008-invalid-base64-value-received-in-attachm refused, real sandbox traffic accepted (10 Nov 2026)',
    check(ctx) {
      for (const s of B.supportingInfo(ctx.bundle)) {
        const a = s.attachment;
        if (!a) continue;
        const data = a.data == null ? '' : String(a.data).replace(/\s+/g, '');
        const b64 = data.length > 0 && data.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(data);
        if (!b64 || !['ATT', 'INV', 'DOB'].includes(s.category))
          return [{ path: `supportingInfo[${s.sequence}]`, message: `Invalid Base64 value received in attachment for item ${s.code || s.category}. Please try again with valid Base64 value. Please refer to https://hl7.org/fhir/R4/datatypes.html#Attachment` }];
      }
      return [];
    },
  },
  {
    id: 'admission-after-discharge', code: 'PAYR-1357', actions: [CLAIM, DISCHARGE], observed: [CLAIM],
    // On the discharge from NHA's discharge guideline (27 Nov 2026, row 16), same text.
    source: 'fixture error-payr-1357-admission-date-cannot-be-after-the-disch (16 Nov 2026); accepted once the discharge carried a time; ' + GUIDE + ', row 16',
    check(ctx) {
      const d = B.dates(ctx.bundle);
      if (d.admissionMs != null && d.dischargeMs != null && d.admissionMs > d.dischargeMs)
        return [{ path: 'Claim.supportingInfo[DSDE]', message: 'Admission date cannot be after the discharge date. Hence request will not be processed. Please correct the data and try again.' }];
      return [];
    },
  },
  {
    id: 'discharge-registration-window', code: 'PAYR-1358', actions: [DISCHARGE], observed: [],
    // PREDICTED: counted as registration minus admission, in whole days; registration before admission passes
    // (the real lama-claim fixture carries EDT months before ADDD).
    source: GUIDE + ', row 17; window from PLAN-FLAGS 2.22 (AllowedAdmissionBeforeRegistrationInDays 5); predicted',
    check(ctx) {
      const a = B.dates(ctx.bundle).admissionMs;
      const r = B.toMs(B.registration(ctx.bundle));
      if (a != null && r != null && (r - a) > REGISTRATION_MAX_DAYS * 86400000)
        return [{ path: 'Claim.supportingInfo[EDT]', message: `Registration of the patient is allowed maximum upto ${REGISTRATION_MAX_DAYS} days after admission. Hence request will not be processed. Please correct the data and try again.` }];
      return [];
    },
  },
  {
    id: 'discharge-requested-treatment', code: 'PAYR-1318', actions: [DISCHARGE], observed: [],
    // PREDICTED: the bundle has no item status, so "Requested" is read as a procedure line (an item that is not an implant).
    source: GUIDE + ', row 18; predicted',
    check(ctx) { return packageLines(ctx.items).length ? [] : [{ path: 'Claim.item', message: `No requested treatment plan found for case number ${caseNo(ctx)}. Please try again with valid items.` }]; },
  },
  {
    id: 'discharge-lama-dama-lm100', code: 'PAYR-1362', actions: [DISCHARGE], observed: [],
    // Rows 19 and 20 share one code and one text: no LM100, or LM100 on a sequence the pre-auth already used.
    // The pre-auth's sequences come from the case the mock holds; a case it does not hold has none to compare.
    source: GUIDE + ', rows 19 and 20',
    check: lm100Problem,
  },
  {
    id: 'discharge-user-token', code: 'PAYR-1366', actions: [DISCHARGE], observed: [],
    // PREDICTED from the guideline, not seen in real traffic: where the token travels is not published. The mock reads
    // header x-hcx-user_token (or x-hcx-user-token) and accepts a three-part JWT shape; only a supplied token is checked.
    source: GUIDE + ', row 21; carrier and format predicted',
    check(ctx) {
      const t = ctx.userToken;
      if (t == null) return [];
      if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(String(t).trim()))
        return [{ path: 'x-hcx-user_token', message: 'Invalid biometric user token received. Please try again with valid biometric details of the beneficiary. For any issues with biometric, please try with Authentication Consent Questionnaire for discharge, details for which has been received in insurance plan.' }];
      return [];
    },
  },
  // Withdrawn 29 Nov 2026: PAYR-1363 on the discharge (workflow 14). It was a prediction from the message text; a replay
  // of 10 real discharges NHA acknowledged on 27-28 Nov with no biometric token and no consent answer showed 1518 does
  // not ask for either at discharge. PAYR-1363 stays on the claim (claim-consent-or-biometric), where it was seen.
  {
    id: 'unpriced-line', code: 'PAYR-1323', actions: [CLAIM], observed: [CLAIM],
    // 1518 said "wallet" but the cause was the line: LM100 with no room level, wrong speciality, 12,000; accepted at
    // STRAT006a 1,800 under SG (fixture lama-claim). A line at or below what 1518 approved on the pre-auth passes (MN001A, 20 Nov).
    source: 'fixture error-payr-1323-insufficient-wallet-balance-hence-the-r refused, fixture lama-claim accepted (18 Nov 2026); the reference HIMS',
    check(ctx) {
      const msg = 'Insufficient wallet balance. Hence the request will not be processed.';
      for (const l of packageLines(ctx.items)) {
        const p = pkg(l.code);
        if (!p) continue;
        const approved = ctx.caseRec && (ctx.caseRec.packages.find(x => x.code === l.code) || {}).eligible;
        const byLevel = p.rates.length > 0 && (yes(p, 'StratificationAllowed') || p.amount === 0);
        let cap = null;
        if (byLevel) {
          if (!l.strat.length) return [{ path: `item[${l.index}].modifier`, message: msg }];
          const r = p.rates.find(x => x.code === l.strat[0]);
          cap = r ? (p.amount || 0) + r.amount : null;   // package amount + level rate, as 1518 priced MN001A (20 Nov)
        } else if (typeof p.amount === 'number' && p.amount > 0) cap = p.amount;
        if (l.amount == null) return [{ path: `item[${l.index}].net`, message: msg }];
        const limit = Math.max(cap || 0, approved || 0);
        if (cap != null && l.amount > limit) return [{ path: `item[${l.index}].net`, message: msg }];
      }
      return [];
    },
  },
  {
    id: 'wallet', code: 'PAYR-1323', actions: [CLAIM], observed: [CLAIM],
    // The family cover is 5,00,000 a year in the plan. 1518's cover answers carry no wallet amount, so how 1518 counts the balance is not known; the mock takes off every approved claim.
    source: 'fixture error-payr-1323-insufficient-wallet-balance-hence-the-r text; plan generalCost 500000 (real sandbox traffic)',
    check(ctx) {
      const m = B.member(ctx.bundle);
      const left = m ? state.walletLeft(m) : null;
      const t = B.total(ctx.bundle);
      if (left != null && t != null && t > left) return [{ path: 'Claim.total', message: 'Insufficient wallet balance. Hence the request will not be processed.' }];
      return [];
    },
  },
];

// Findings that do not refuse: what 1518 or NHA did instead of refusing.
const NOTES = [
  {
    id: 'repeated-package', code: 'ADJ-REPEAT', actions: [PREAUTH],
    source: 'Observed in real sandbox traffic on a 13 Nov top-up: a repeated package code was added in the adjudication, eligible 24,000 on 12,000 + 3,600 (fixture enhancement-approved)',
    check(ctx) {
      if (ctx.kind !== 'enhancement') return [];
      const counts = {};
      for (const l of packageLines(ctx.items)) counts[l.code] = (counts[l.code] || 0) + 1;
      const rep = Object.keys(counts).filter(c => counts[c] > 1);
      return rep.map(c => ({ path: 'Claim.item', message: `Package ${c} is repeated; 1518 adds each repeat at the package rate in adjudication.` }));
    },
  },
];

function validate(action, bundle, ctxIn) {
  const ctx = Object.assign({ action, bundle, items: B.items(bundle), kind: 'new', caseRec: null }, ctxIn || {});
  const findings = [];
  for (const r of RULES) {
    if (!r.actions.includes(action)) continue;
    for (const f of r.check(ctx)) findings.push({ code: r.code, rule: r.id, message: f.message, path: f.path, source: r.source, refuse: true });
  }
  for (const n of NOTES) {
    if (!n.actions.includes(action)) continue;
    for (const f of n.check(ctx)) findings.push({ code: n.code, rule: n.id, message: f.message, path: f.path, source: n.source, refuse: false });
  }
  return findings;
}

function list() {
  return RULES.concat(NOTES).map(r => ({ id: r.id, code: r.code, actions: r.actions, observed: r.observed || [], source: r.source }));
}

module.exports = { RULES, NOTES, validate, list, PMJAY_POLICY, pkg, yes, conservative, COVER, PLAN, PREAUTH, CLAIM, DISCHARGE, REGISTRATION_MAX_DAYS };
