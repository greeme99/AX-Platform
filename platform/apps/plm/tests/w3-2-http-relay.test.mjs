// PLM 개발 HTTP Relay의 실패 재시도와 성공 발행 완료를 검증한다.
import assert from "node:assert/strict";
import test from "node:test";

test("Revision Released HTTP Relay retries failure and marks only success", async () => {
  const previousTransport = process.env.OUTBOX_TRANSPORT;
  const previousUrl = process.env.OUTBOX_HTTP_REVISION_RELEASED_URL;
  const previousFetch = globalThis.fetch;
  process.env.OUTBOX_TRANSPORT = "http";
  process.env.OUTBOX_HTTP_REVISION_RELEASED_URL = "http://localhost:4000/api/internal/events/plm-revision-released";

  const event = {
    id: "019f84a7-da31-75d7-bbca-b76a00e101c6",
    type: "com.ax.plm.revision.released.v1",
    payload: {
      specversion: "1.0",
      id: "019f84a7-da31-75d7-bbca-b76a00e101c6",
      source: "/domains/plm",
      type: "com.ax.plm.revision.released.v1",
      time: "2026-07-21T00:00:00.000Z",
      datacontenttype: "application/json",
      data: { productCode: "ITEM-001", revisionCode: "B" },
    },
    publishedAt: null,
    createdAt: new Date("2026-07-21T00:00:00.000Z"),
  };
  let published = false;
  let attempts = 0;
  let query;
  let deliveredBody;
  const prisma = {
    outbox: {
      findMany: async (args) => {
        query = args;
        return published ? [] : [event];
      },
      updateMany: async () => {
        published = true;
        return { count: 1 };
      },
      update: async () => {
        attempts += 1;
        return event;
      },
    },
  };

  try {
    const { OutboxRelay } = await import("../dist/common/outbox-relay.service.js");
    const relay = new OutboxRelay(prisma);
    globalThis.fetch = async (_url, init) => {
      deliveredBody = init.body;
      return { ok: false, status: 503 };
    };
    assert.equal(await relay.flushBatch(), 0);
    assert.equal(attempts, 1);
    assert.equal(published, false);
    assert.equal(query.where.type, "com.ax.plm.revision.released.v1");
    assert.deepEqual(JSON.parse(deliveredBody), event.payload);

    globalThis.fetch = async () => ({ ok: true, status: 200 });
    assert.equal(await relay.flushBatch(), 1);
    assert.equal(attempts, 1);
    assert.equal(published, true);
  } finally {
    if (previousTransport === undefined) delete process.env.OUTBOX_TRANSPORT;
    else process.env.OUTBOX_TRANSPORT = previousTransport;
    if (previousUrl === undefined) delete process.env.OUTBOX_HTTP_REVISION_RELEASED_URL;
    else process.env.OUTBOX_HTTP_REVISION_RELEASED_URL = previousUrl;
    globalThis.fetch = previousFetch;
  }
});
