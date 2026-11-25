'use strict';
// NHA's External NHCX Payer Service, which integrators use in the sandbox to act as 1518's desks:
//   POST <sandbox>/nhcxpayerservice/v1/get/user-role      {caseid, payerid:"1518"}      -> {currentuserrole, errormessage}
//   POST <beta>/nhcxpayerservice/wrapper/process/case       {casenumber, action, receivercode, usecase, correlationid,
//                                                            sendercode, memberid, remarks}
// Source: NHA's "NHCX Payer Service API Workflow Guide for External Integrators" (10 Nov 2026) for the desks, their
// actions and use cases. Answer shapes are NHA's real answers posted in the PMJAY pilot group:
//   get/user-role  200 {"currentuserrole":"SHA-Trust","errormessage":null}                          (13 Nov 2026)
//                  200 {"currentuserrole":null,"errormessage":"No Data found with the caseid X. ..."} (29 Sep 2026)
//   process/case   200 {timestamp dd/MM/yyyy HH:mm:ss:fff, api_call_id null, correlation_id null,
//                       result {sender_code null, recipient_code null, entity_type "claim", protocol_status
//                       "request.dispatched"}, error null, message null}                                (13 Nov 2026)
//                  400 {timestamp ISO, api_call_id null, correlation_id null,
//                       error {code "Event Meta Log not found for correlationId: X", message "Bad request"}}  (8 Oct 2026)
//                  500 Spring {timestamp, status 500, error "Internal Server Error", path}          (28 Sep, 13 Nov 2026)
// The desk chain. Measured (PMJAY-1518-LEARNINGS.md, 19 Nov 2026, our own token): PPD Approve decides the pre-auth;
// claim CEX Forward -> CPD cpdApprove -> ACO Approve -> SHA Approve decides the claim; cpdReject at CPD moves the case to
// Medical Audit Committee and Reject there ends it; Pending at CPD comes back as a query on the claim. get/user-role
// answered "No Data found" after a final decision. Every other step below is the mock's PREDICTION and says so.
// What NHA answers to an action a desk does not take is not known either; Kajol's 13 Nov call with a wrong use case
// got Spring's 500, so the mock answers that.

// next: the desk the case moves to, or a final decision for the engine: 'approve' | 'reject' | 'query'.
const DESKS = {
  'PPD-Trust': { useCase: 'PREAUTH', entity: 'preauth', actions: { Approve: 'approve', Reject: 'reject', Query: 'query' } },
  'CEX-Trust': { useCase: 'CLAIM', entity: 'claim', actions: { Forward: 'CPD-Trust' } },
  'CPD-Trust': { useCase: 'CLAIM', entity: 'claim', actions: { cpdApprove: 'ACO-Trust', cpdReject: 'Medical Audit Committee', Pending: 'query' } },
  // prediction: Approve at the committee overrides CPD's rejection and goes on to ACO; iQuery is a query
  'Medical Audit Committee': { useCase: 'Medical Audit Committee', entity: 'claim', actions: { Approve: 'ACO-Trust', Reject: 'reject', iQuery: 'query' } },
  // prediction: Reject and Pending at ACO end and query as their names say
  'ACO-Trust': { useCase: 'CLAIM', entity: 'claim', actions: { Approve: 'SHA-Trust', Reject: 'reject', Pending: 'query' } },
  // prediction: a rejection at SHA goes to the Claim Review Committee. 2026111810000228 was at that committee on
  // 25 Nov 2026 after a rejection at the Medical Audit Committee on 19 Nov; what sent it there was not seen.
  'SHA-Trust': { useCase: 'CLAIM', entity: 'claim', actions: { Approve: 'approve', Reject: 'Claim Review Committee', Pending: 'query' } },
  'Claim Review Committee': { useCase: 'Claim Review Committee', entity: 'claim', actions: { Approve: 'approve', Reject: 'reject', Pending: 'query' } },
};

function pad(n, w) { return String(n).padStart(w || 2, '0'); }
// NHA's success stamp dd/MM/yyyy HH:mm:ss:fff in IST
function stamp(ms) {
  const d = new Date((ms || Date.now()) + 330 * 60000);
  return pad(d.getUTCDate()) + '/' + pad(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear() + ' ' + pad(d.getUTCHours()) + ':' +
    pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds()) + ':' + pad(d.getUTCMilliseconds(), 3);
}
function caseId(v) { const m = String(v || '').trim().match(/(\d{16})$/); return m ? m[1] : ''; }

/**
 * engineCase(id) -> the engine's case or null; decide(id, 'approve'|'reject'|'query', remarks) -> applies a final
 * decision through the server's desk (a callback to the HIMS) and returns true when there was a request to decide.
 */
function create({ engineCase, decide }) {
  const cases = new Map();   // 16-digit id -> { desk, correlationId?, memberId?, history: [] }

  // Where a case is: what a test seeded or an action moved it to, else from what the engine holds open.
  function deskOf(id) {
    const held = cases.get(id);
    if (held && held.desk) return held.desk;
    // a case the desks let go of comes back only with a new request the engine holds (a query answered, a claim)
    const c = engineCase && engineCase(id);
    if (!c || !c.pendingEvent) return null;
    if (c.pendingEvent.action === 'preauth/submit') return 'PPD-Trust';
    if (c.pendingEvent.action === 'claim/submit') return 'CEX-Trust';
    return null;
  }

  function seed({ caseid, desk, correlationId, memberId }) {
    const id = caseId(caseid);
    if (!id) return { status: 400, body: { error: 'caseid must end in a 16-digit case id.' } };
    if (desk == null) { cases.delete(id); return { status: 200, body: { caseid: id, desk: null } }; }
    if (!DESKS[desk]) return { status: 400, body: { error: 'desk must be one of: ' + Object.keys(DESKS).join(', ') } };
    cases.set(id, { desk, correlationId: correlationId || '', memberId: memberId || '', history: [] });
    return { status: 200, body: { caseid: id, desk } };
  }

  function list() { return [...cases.entries()].map(([id, c]) => Object.assign({ caseid: id }, c)); }

  function role(b) {
    const id = String((b && b.caseid) || '').trim();
    const desk = deskOf(caseId(id));
    if (!desk) return { status: 200, body: { currentuserrole: null, errormessage: 'No Data found with the caseid ' + id + '. Please use the current active case id.' } };
    return { status: 200, body: { currentuserrole: desk, errormessage: null } };
  }

  function spring500() {
    return { status: 500, body: { timestamp: new Date().toISOString().replace('Z', '+00:00'), status: 500, error: 'Internal Server Error',
      path: '/nhcxpayerservice/wrapper/process/case' } };
  }
  function badRequest(code) {
    return { status: 400, body: { timestamp: new Date().toISOString().replace('Z', '+00:00'), api_call_id: null, correlation_id: null,
      error: { code, message: 'Bad request' } } };
  }

  function act(b) {
    b = b || {};
    const id = caseId(b.casenumber);
    const desk = id ? deskOf(id) : null;
    const corr = String(b.correlationid || '');
    // not seen from NHA for a case at no desk; the mock answers as it does for an unknown conversation
    if (!desk) return badRequest('Event Meta Log not found for correlationId: ' + corr);
    const d = DESKS[desk];
    const seeded = cases.get(id);
    if (seeded && seeded.correlationId && seeded.correlationId !== corr) return badRequest('Event Meta Log not found for correlationId: ' + corr);
    if (!corr) return badRequest('Event Meta Log not found for correlationId: ');
    if (String(b.receivercode || '').replace(/@hcx$/i, '') !== '1518') return spring500();
    if (b.usecase !== d.useCase || !Object.prototype.hasOwnProperty.call(d.actions, b.action)) return spring500();

    const next = d.actions[b.action];
    const rec = cases.get(id) || { desk, history: [] };
    rec.history.push({ at: new Date().toISOString(), desk, action: b.action, remarks: b.remarks || '' });
    if (DESKS[next]) { rec.desk = next; cases.set(id, rec); }
    else {
      // a final decision or a query: the desk lets go of the case (measured: "No Data found" after a final decision;
      // after a query, a prediction), and the engine sends 1518's answer to the HIMS when it holds the request
      rec.desk = null; cases.set(id, rec);
      if (decide) decide(id, next, b.remarks || '');
    }
    return { status: 200, body: { timestamp: stamp(), api_call_id: null, correlation_id: null,
      result: { sender_code: null, recipient_code: null, entity_type: d.entity, protocol_status: 'request.dispatched' }, error: null, message: null } };
  }

  return { role, act, seed, list, deskOf, DESKS };
}

module.exports = { create, DESKS, caseId, stamp };
