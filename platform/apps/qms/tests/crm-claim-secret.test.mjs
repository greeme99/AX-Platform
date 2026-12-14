// CRM 클레임 수신이 X-Internal-Event-Secret 누락·불일치 요청을 401로 거부하는지 런타임으로 검증한다(PR #4).
import assert from "node:assert/strict";
import test from "node:test";
import { QmsEventsController } from "../dist/integration/qms-events.controller.js";

const event = { id: "evt-1", type: "com.ax.crm.customer-claim.received.v1", data: { claimId: "c-1" } };
const untouchedPrisma = new Proxy({}, { get: () => { throw new Error("prisma must not be reached"); } });
const is401 = (e) => e?.problem?.status === 401;

test("CRM claim intake rejects missing or wrong X-Internal-Event-Secret", async () => {
  const prev = process.env.INTERNAL_EVENT_SECRET;
  process.env.INTERNAL_EVENT_SECRET = "test-only-secret";
  try {
    const c = new QmsEventsController(untouchedPrisma);
    for (const handler of ["onCrmCustomerClaim", "onCrmCustomerClaimReceived"]) {
      await assert.rejects(c[handler](undefined, event), is401, `${handler}: missing header`);
      await assert.rejects(c[handler]("wrong", event), is401, `${handler}: wrong header`);
    }
  } finally {
    if (prev === undefined) delete process.env.INTERNAL_EVENT_SECRET; else process.env.INTERNAL_EVENT_SECRET = prev;
  }
});
