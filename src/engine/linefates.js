'use strict';
// What 1518@hcx does to single claim lines, copied from its real answers. Each rule names the message it was seen in.
//
// 1. LM100 beside another procedure: the other line is "Cancelled" and only LM100 is paid. Seen 25 Nov 2026 on
//    A/1675/26: the claim carried SN063D and LM100 (message 146342); 1518 answered SN063D "Cancelled", LM100
//    "Approved", benefit 1,800, LM100's amount alone (message 146344). NHA's LAMA_DAMA_Claim_Submission note says the
//    same. A claim with the package alone (no LM100) is paid in full: seen on the death-after-surgery claims; for a
//    LAMA or DAMA after surgery that is PREDICTED until a real run shows it.
// 2. A claim query answer whose items carry no productOrService.text: the claim is approved but every item stays
//    "Queried" with "No query response comments received", benefit 0. Seen 25 Nov 2026 on A/1672/26: the answer was in
//    supportingInfo NMI / CQD only (message 146288); 1518 answered as above (message 146290); the same on 19 Nov
//    (145072). NHA's Query/Response sample puts the remark in item.productOrService.text. That an answer carrying that
//    text is paid is PREDICTED until a real run shows it.
const NO_QUERY_ANSWER = ' : No query response comments received.';

function claimOf(bundle) {
  return ((bundle && bundle.entry) || []).map(e => e && e.resource).find(r => r && r.resourceType === 'Claim') || null;
}

/**
 * Marks each priced line (engine priceLines output, same order as Claim.item) with the fate 1518 gives it:
 * { status: 'Cancelled' | 'Queried', reason, approved: 0 }. Lines it pays are left alone. Returns the marked lines.
 */
function apply(bundle, kind, lines) {
  const claim = claimOf(bundle);
  const raw = (claim && claim.item) || [];
  const hasLm100 = lines.some(l => l.code === 'LM100');
  if (hasLm100 && lines.some(l => l.code !== 'LM100')) {
    for (const l of lines) if (l.code !== 'LM100') Object.assign(l, { status: 'Cancelled', reason: ' : null', approved: 0 });
  }
  if (kind === 'claim-query-reply') {
    const answered = raw.length > 0 && raw.every(it => it && it.productOrService && String(it.productOrService.text || '').trim() !== '');
    if (!answered) for (const l of lines) if (!l.status) Object.assign(l, { status: 'Queried', reason: NO_QUERY_ANSWER, approved: 0 });
  }
  return lines;
}

/** What the claim is paid: the eligible amount of every line 1518 did not cancel or keep queried. */
function paid(lines, eligibleOf) {
  return lines.reduce((s, l) => s + (l.status ? 0 : eligibleOf(l)), 0);
}

module.exports = { apply, paid, NO_QUERY_ANSWER };
