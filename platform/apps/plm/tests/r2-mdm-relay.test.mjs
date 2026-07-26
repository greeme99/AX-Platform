// R-2 MDM 위임 릴레이의 서비스계정·대상별 완료·4xx 종단 실패를 검증한다.
import assert from "node:assert/strict";
import test from "node:test";

const event = {
  id: "019f84a7-da31-75d7-bbca-b76a00e101c6",
  type: "com.ax.plm.revision.released.v1",
  payload: {
    id: "019f84a7-da31-75d7-bbca-b76a00e101c6",
    data: {
      productId: "019f84a7-da31-75d7-bbca-b76a00e10001",
      revisionId: "019f84a7-da31-75d7-bbca-b76a00e10002",
      effectiveFrom: "2026-07-26",
    },
  },
  publishedAt: null,
  mesDeliveredAt: null,
  mdmProjectionDeliveredAt: null,
  failedAt: null,
  archivedAt: null,
  createdAt: new Date("2026-07-26T00:00:00.000Z"),
};

function relayEnvironment() {
  return {
    OUTBOX_TRANSPORT: "http",
    OUTBOX_HTTP_REVISION_RELEASED_URL: "http://mes.test/revision-released",
    OUTBOX_HTTP_MDM_ITEM_PROJECTION_URL: "http://mdm.test/api/v1/internal/plm/item-projection",
    MDM_RELAY_TOKEN_URL: "http://keycloak.test/token",
    MDM_RELAY_CLIENT_ID: "svc-plm-relay",
    MDM_RELAY_CLIENT_SECRET: "test-secret",
  };
}

function setEnvironment(values) {
  const previous = {};
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function freshEvent() {
  return structuredClone(event);
}

function prismaFor(current) {
  const updates = [];
  const productUpdates = [];
  return {
    updates,
    productUpdates,
    outbox: {
      findMany: async () => current.publishedAt || current.failedAt ? [] : [current],
      updateMany: async (args) => {
        updates.push(args);
        Object.assign(current, args.data);
        return { count: 1 };
      },
      update: async () => {
        current.attempts = (current.attempts ?? 0) + 1;
        return current;
      },
    },
    product: {
      findUnique: async () => ({
        id: current.payload.data.productId,
        productCode: "ITEM-R2-001",
        productName: "릴레이 검증 품목",
        productNameEn: "Relay Verification Item",
        productType: "PRODUCT",
        productGroup: "ELEC",
        baseUom: "EA",
        companyCode: "1000",
        plantCode: "P100",
      }),
      updateMany: async (args) => {
        productUpdates.push(args);
        return { count: 1 };
      },
    },
    itemRevision: {
      findUnique: async () => ({
        id: current.payload.data.revisionId,
        productId: current.payload.data.productId,
        revisionCode: "C",
        spec: "24V / 3A",
        drawingNo: "DWG-C",
      }),
    },
  };
}

function token() {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 120 })).toString("base64url");
  return `header.${payload}.signature`;
}

test("R-2 delivers MES and MDM once, persists the MDM correlation, and caches the service token", async () => {
  const restore = setEnvironment(relayEnvironment());
  const previousFetch = globalThis.fetch;
  const current = freshEvent();
  const prisma = prismaFor(current);
  const calls = [];
  try {
    const { OutboxRelay } = await import("../dist/common/outbox-relay.service.js");
    const relay = new OutboxRelay(prisma);
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      if (url === "http://keycloak.test/token") return { ok: true, json: async () => ({ access_token: token() }) };
      if (url === "http://mes.test/revision-released") return { ok: true, status: 200 };
      return { ok: true, status: 201, json: async () => ({ mdmItemId: "019f84a7-da31-75d7-bbca-b76a00e19999" }) };
    };

    assert.equal(await relay.flushBatch(), 1);
    assert.equal(current.publishedAt instanceof Date, true);
    assert.equal(current.mesDeliveredAt instanceof Date, true);
    assert.equal(current.mdmProjectionDeliveredAt instanceof Date, true);
    assert.equal(prisma.productUpdates[0].data.legacyMdmItemId, "019f84a7-da31-75d7-bbca-b76a00e19999");
    const mdmCall = calls.find((call) => call.url === "http://mdm.test/api/v1/internal/plm/item-projection");
    assert.equal(mdmCall.init.headers.Authorization, `Bearer ${token()}`);
    assert.equal(mdmCall.init.headers["Idempotency-Key"], current.id);
    assert.equal(JSON.parse(mdmCall.init.body).sourceRefId, current.payload.data.productId);
    assert.equal(calls.filter((call) => call.url === "http://keycloak.test/token").length, 1);
  } finally {
    restore();
    globalThis.fetch = previousFetch;
  }
});

test("R-2 records MDM 4xx as a terminal failure without incrementing attempts", async () => {
  const restore = setEnvironment(relayEnvironment());
  const previousFetch = globalThis.fetch;
  const current = freshEvent();
  const prisma = prismaFor(current);
  try {
    const { OutboxRelay } = await import("../dist/common/outbox-relay.service.js");
    const relay = new OutboxRelay(prisma);
    globalThis.fetch = async (url) => {
      if (url === "http://keycloak.test/token") return { ok: true, json: async () => ({ access_token: token() }) };
      if (url === "http://mes.test/revision-released") return { ok: true, status: 200 };
      return { ok: false, status: 403 };
    };

    assert.equal(await relay.flushBatch(), 0);
    assert.equal(current.failedAt instanceof Date, true);
    assert.match(current.failureReason, /HTTP 403/);
    assert.equal(current.attempts, undefined);
    assert.equal(await relay.flushBatch(), 0);
    assert.equal(prisma.updates.filter((update) => update.data.failedAt).length, 1);
  } finally {
    restore();
    globalThis.fetch = previousFetch;
  }
});

test("R-2 retries an MDM 5xx without recording a terminal failure", async () => {
  const restore = setEnvironment(relayEnvironment());
  const previousFetch = globalThis.fetch;
  const current = freshEvent();
  const prisma = prismaFor(current);
  try {
    const { OutboxRelay } = await import("../dist/common/outbox-relay.service.js");
    const relay = new OutboxRelay(prisma);
    globalThis.fetch = async (url) => {
      if (url === "http://keycloak.test/token") return { ok: true, json: async () => ({ access_token: token() }) };
      if (url === "http://mes.test/revision-released") return { ok: true, status: 200 };
      return { ok: false, status: 503 };
    };

    assert.equal(await relay.flushBatch(), 0);
    assert.equal(current.failedAt, null);
    assert.equal(current.attempts, 1);
  } finally {
    restore();
    globalThis.fetch = previousFetch;
  }
});

test("R-6 archives an event without treating the Archive as a business consumer", async () => {
  const restore = setEnvironment({ ...relayEnvironment(), OUTBOX_TRANSPORT: "log", ARCHIVE_URL: "http://archive.test/api/v1/internal/events/archive" });
  const previousFetch = globalThis.fetch;
  const current = { ...freshEvent(), type: "com.ax.plm.engineering-change.approved.v1", attempts: 3 };
  const updates = [];
  const prisma = {
    outbox: {
      count: async () => 0,
      findMany: async () => [current],
      updateMany: async (args) => {
        updates.push(args);
        Object.assign(current, args.data);
        return { count: 1 };
      },
    },
  };
  const calls = [];
  try {
    const { OutboxRelay } = await import("../dist/common/outbox-relay.service.js");
    const relay = new OutboxRelay(prisma);
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      if (url === "http://keycloak.test/token") return { ok: true, json: async () => ({ access_token: token() }) };
      return { ok: true, status: 200 };
    };

    assert.equal(await relay.flushBatch(), 0);
    assert.equal(current.archivedAt instanceof Date, true);
    assert.equal(current.publishedAt, null);
    assert.equal(current.attempts, 3);
    const archiveCall = calls.find((call) => call.url === "http://archive.test/api/v1/internal/events/archive");
    assert.deepEqual(JSON.parse(archiveCall.init.body), current.payload);
    assert.equal(archiveCall.init.headers["Idempotency-Key"], undefined);
    assert.equal(updates.length, 1);
  } finally {
    restore();
    globalThis.fetch = previousFetch;
  }
});

test("R-6 leaves archivedAt pending when Archive fails without changing business delivery", async () => {
  const restore = setEnvironment({
    ...relayEnvironment(),
    OUTBOX_HTTP_MDM_ITEM_PROJECTION_URL: undefined,
    ARCHIVE_URL: "http://archive.test/api/v1/internal/events/archive",
  });
  const previousFetch = globalThis.fetch;
  const current = freshEvent();
  let attempts = 0;
  const prisma = {
    outbox: {
      findMany: async (args) => args.where.archivedAt === null ? [current] : [current],
      updateMany: async (args) => {
        Object.assign(current, args.data);
        return { count: 1 };
      },
      update: async () => {
        attempts += 1;
        return current;
      },
    },
  };
  try {
    const { OutboxRelay } = await import("../dist/common/outbox-relay.service.js");
    const relay = new OutboxRelay(prisma);
    globalThis.fetch = async (url) => {
      if (url === "http://mes.test/revision-released") return { ok: true, status: 200 };
      if (url === "http://keycloak.test/token") return { ok: true, json: async () => ({ access_token: token() }) };
      return { ok: false, status: 503 };
    };

    assert.equal(await relay.flushBatch(), 1);
    assert.equal(current.publishedAt instanceof Date, true);
    assert.equal(current.archivedAt, null);
    assert.equal(attempts, 0);
  } finally {
    restore();
    globalThis.fetch = previousFetch;
  }
});
