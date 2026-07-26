// CRM Event Archive 재시도가 Shadow 업무 전달 상태와 분리되는지 검증한다.
import assert from "node:assert/strict";
import test from "node:test";
import { ArchiveRelay } from "../dist/common/archive-relay.service.js";

test("Archive failure leaves CRM business state untouched and retries archived_at only", async () => {
  const previousUrl = process.env.ARCHIVE_URL;
  const previousTokenUrl = process.env.ARCHIVE_TOKEN_URL;
  const previousClientId = process.env.ARCHIVE_CLIENT_ID;
  const previousClientSecret = process.env.ARCHIVE_CLIENT_SECRET;
  const previousFetch = globalThis.fetch;
  process.env.ARCHIVE_URL = "http://127.0.0.1:4050/api/v1/internal/events/archive";
  process.env.ARCHIVE_TOKEN_URL = "http://127.0.0.1:8081/token";
  process.env.ARCHIVE_CLIENT_ID = "test-client";
  process.env.ARCHIVE_CLIENT_SECRET = "test-secret";
  const event = { id: "0190f5f8-7c20-7000-8000-000000000201", payload: { id: "0190f5f8-7c20-7000-8000-000000000201" }, archivedAt: null, createdAt: new Date() };
  const updates = [];
  const prisma = { outbox: { findMany: async () => [event], updateMany: async (input) => { updates.push(input); return { count: 1 }; } } };
  try {
    const relay = new ArchiveRelay(prisma);
    globalThis.fetch = async () => ({ ok: false, status: 503 });
    assert.equal(await relay.flushBatch(), 0);
    assert.equal(updates.length, 0);
    globalThis.fetch = async (url) => String(url).includes("/token") ? ({ ok: true, json: async () => ({ access_token: "test-token", expires_in: 60 }) }) : ({ ok: true, status: 200 });
    assert.equal(await relay.flushBatch(), 1);
    assert.deepEqual(Object.keys(updates[0].data), ["archivedAt"]);
    assert.deepEqual(updates[0].where, { id: event.id, archivedAt: null });
  } finally {
    if (previousUrl === undefined) delete process.env.ARCHIVE_URL;
    else process.env.ARCHIVE_URL = previousUrl;
    if (previousTokenUrl === undefined) delete process.env.ARCHIVE_TOKEN_URL;
    else process.env.ARCHIVE_TOKEN_URL = previousTokenUrl;
    if (previousClientId === undefined) delete process.env.ARCHIVE_CLIENT_ID;
    else process.env.ARCHIVE_CLIENT_ID = previousClientId;
    if (previousClientSecret === undefined) delete process.env.ARCHIVE_CLIENT_SECRET;
    else process.env.ARCHIVE_CLIENT_SECRET = previousClientSecret;
    globalThis.fetch = previousFetch;
  }
});
