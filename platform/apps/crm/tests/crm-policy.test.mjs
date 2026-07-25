// CRM 상태전이·SLA·Handoff·AI Human-in-the-loop 정책의 회귀를 방지한다.
import assert from "node:assert/strict";
import test from "node:test";
import { assertHandoff, canTransition, CLAIM_TRANSITIONS, insightDecisionStatus, LEAD_TRANSITIONS, OPPORTUNITY_TRANSITIONS, SERVICE_TRANSITIONS, slaHours } from "../dist/crm/crm.policy.js";

test("lead and opportunity terminal transitions are enforced", () => {
  assert.equal(canTransition(LEAD_TRANSITIONS, "QUALIFIED", "CONVERTED"), true);
  assert.equal(canTransition(LEAD_TRANSITIONS, "CONVERTED", "QUALIFYING"), false);
  assert.equal(canTransition(OPPORTUNITY_TRANSITIONS, "NEGOTIATION", "WON"), true);
  assert.equal(canTransition(OPPORTUNITY_TRANSITIONS, "WON", "PROPOSAL"), false);
});

test("service and claim flows preserve resolution boundaries", () => {
  assert.equal(canTransition(SERVICE_TRANSITIONS, "WAITING_CUSTOMER", "IN_PROGRESS"), true);
  assert.equal(canTransition(SERVICE_TRANSITIONS, "NEW", "RESOLVED"), false);
  assert.equal(canTransition(CLAIM_TRANSITIONS, "REFERRED_TO_QMS", "RESPONSE_READY"), true);
  assert.equal(canTransition(CLAIM_TRANSITIONS, "REFERRED_TO_QMS", "CLOSED"), false);
});

test("ERP handoff requires a won opportunity and ERP customer", () => {
  assert.match(assertHandoff("NEGOTIATION", "customer", "NOT_REQUESTED"), /WON/);
  assert.match(assertHandoff("WON", null, "NOT_REQUESTED"), /Customer/);
  assert.match(assertHandoff("WON", "customer", "PENDING"), /already/);
  assert.equal(assertHandoff("WON", "customer", "NOT_REQUESTED"), undefined);
});

test("SLA policy and AI decision stay deterministic", () => {
  assert.deepEqual(slaHours("CRITICAL"), [1, 8]);
  assert.deepEqual(slaHours("LOW"), [24, 120]);
  assert.equal(insightDecisionStatus("PROPOSED", "ACCEPTED"), true);
  assert.equal(insightDecisionStatus("ACCEPTED", "REJECTED"), false);
});
