// Integration Service의 Shadow 전달과 Inbox 재처리를 실행형으로 검증한다.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { IntegrationService } from "../dist/integration/integration.service.js";

const event = {
  specversion: "1.0",
  id: "event-001",
  source: "/erp",
  type: "com.ax.erp.customer.updated.v1",
  time: "2026-07-19T00:00:00.000Z",
  datacontenttype: "application/json",
  data: { companyCode: "AX", erpCustomerId: "CUS-001", version: 1 },
};

test("shadow relay records delivery without calling a live broker", async () => {
  let update;
  const prisma = {
    outbox: {
      findMany: async () => [{ id: "outbox-1" }, { id: "outbox-2" }],
      updateMany: async (input) => { update = input; return { count: 2 }; },
    },
  };
  const result = await new IntegrationService(prisma).relayShadow();

  assert.equal(result.mode, "shadow");
  assert.equal(result.delivered, 2);
  assert.equal(result.liveExternalDelivery, false);
  assert.deepEqual(update.where.id.in, ["outbox-1", "outbox-2"]);
  assert.deepEqual(update.data.attempts, { increment: 1 });
});

test("an identical replay is acknowledged without opening a transaction", async () => {
  const payloadHash = createHash("sha256").update(JSON.stringify(event.data)).digest("hex");
  let transactionOpened = false;
  const prisma = {
    processedEvent: { findUnique: async () => ({ payloadHash }) },
    $transaction: async () => { transactionOpened = true; },
  };
  const result = await new IntegrationService(prisma).consume(event);

  assert.deepEqual(result, { duplicate: true, eventId: event.id });
  assert.equal(transactionOpened, false);
});

test("a replay with the same event ID and changed payload is rejected", async () => {
  const prisma = {
    processedEvent: { findUnique: async () => ({ payloadHash: "different-hash" }) },
  };

  await assert.rejects(
    () => new IntegrationService(prisma).consume(event),
    (error) => error.problem?.status === 409 && error.problem?.title === "Event ID payload conflict",
  );
});
