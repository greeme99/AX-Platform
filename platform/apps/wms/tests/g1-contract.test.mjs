// G1 골격의 핵심 경계가 후속 변경에서 사라지지 않도록 정적 계약을 검증한다.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("Prisma models are isolated in the wms schema", async () => {
  const schema = await read("../prisma/schema.prisma");
  const models = schema.match(/model\s+\w+\s+\{[\s\S]*?\n\}/g) ?? [];
  assert.equal(models.length, 17);
  for (const model of models) assert.match(model, /@@schema\("wms"\)/);
});

test("health endpoint is public and versioned by the global prefix", async () => {
  const [main, health] = await Promise.all([read("../src/main.ts"), read("../src/health.controller.ts")]);
  assert.match(main, /setGlobalPrefix\("api\/v1"\)/);
  assert.match(health, /@Public\(\)/);
  assert.match(health, /@Controller\("health"\)/);
});

test("outbox publisher only accepts the central WMS event type union", async () => {
  const publisher = await read("../src/common/event-publisher.service.ts");
  assert.match(publisher, /type:\s*WmsEventType/);
  assert.match(publisher, /source:\s*"\/domains\/wms"/);
});

test("idempotency claims a database record before business execution", async () => {
  const interceptor = await read("../src/common/idempotency.interceptor.ts");
  assert.match(interceptor, /await this\.claim\(scope, requestHash\)/);
  assert.match(interceptor, /state:\s*"PENDING"/);
  assert.match(interceptor, /state:\s*"COMPLETED"/);
});

test("central ERP catalog contains the approved shipment instruction contract", async () => {
  const catalog = await read("../../../packages/event-schema/src/erp-events.ts");
  assert.match(catalog, /SHIPMENT_INSTRUCTION_ISSUED:\s*"com\.ax\.erp\.shipment-instruction\.issued\.v1"/);
  for (const field of ["shipmentInstructionId", "shipmentInstructionNo", "version", "companyCode", "warehouseCode", "salesOrderId", "requestedShipAt", "lines"]) {
    assert.match(catalog, new RegExp(`${field}:`));
  }
});

test("shipment revision policy only updates before outbound processing starts", async () => {
  const { decideRevision } = await import("../dist/outbound/shipment-instruction-policy.js");
  assert.equal(decideRevision(null, null, 1), "CREATE");
  assert.equal(decideRevision(1, "RECEIVED", 1), "DUPLICATE");
  assert.equal(decideRevision(2, "RECEIVED", 1), "STALE");
  assert.equal(decideRevision(1, "RECEIVED", 2), "UPDATE");
  assert.equal(decideRevision(1, "ALLOCATED", 2), "REJECT_STARTED");
});

test("issued event validator rejects wrong source and non-positive quantities", async () => {
  const { validateIssuedEvent } = await import("../dist/outbound/shipment-instruction-policy.js");
  const event = {
    specversion: "1.0",
    id: "0190f5f8-7c20-7000-8000-000000000001",
    source: "/domains/erp",
    type: "com.ax.erp.shipment-instruction.issued.v1",
    time: "2026-07-18T00:00:00.000Z",
    datacontenttype: "application/json",
    data: {
      shipmentInstructionId: "0190f5f8-7c20-7000-8000-000000000002",
      shipmentInstructionNo: "SI-00000001",
      version: 1,
      companyCode: "AX",
      warehouseCode: "WH-01",
      salesOrderId: "0190f5f8-7c20-7000-8000-000000000003",
      requestedShipAt: "2026-07-19T00:00:00.000Z",
      lines: [{
        lineId: "0190f5f8-7c20-7000-8000-000000000004",
        salesOrderLineId: "0190f5f8-7c20-7000-8000-000000000005",
        itemId: "0190f5f8-7c20-7000-8000-000000000006",
        quantity: "10.000",
        uom: "EA",
      }],
    },
  };
  assert.doesNotThrow(() => validateIssuedEvent(event));
  assert.throws(() => validateIssuedEvent({ ...event, source: "/domains/unknown" }), /Invalid ERP CloudEvent envelope/);
  assert.throws(() => validateIssuedEvent({ ...event, data: { ...event.data, lines: [{ ...event.data.lines[0], quantity: "0" }] } }), /quantity must be positive/);
});

test("internal ERP event endpoints require an OIDC WMS operator role", async () => {
  const controller = await read("../src/outbound/shipment-instruction-events.controller.ts");
  assert.match(controller, /@Controller\("internal\/events"\)/);
  assert.match(controller, /@RequireRole\("operator"\)/);
  assert.doesNotMatch(controller, /@Public\(\)/);
  const idempotency = await read("../src/common/idempotency.interceptor.ts");
  assert.match(idempotency, /originalUrl\.includes\("\/internal\/events\/"\)/);
});

test("event inbox binds id to business key and payload hash", async () => {
  const schema = await read("../prisma/schema.prisma");
  const processed = schema.match(/model ProcessedEvent\s+\{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.match(processed, /businessKey\s+String/);
  assert.match(processed, /payloadHash\s+String/);
  const consumer = await read("../src/outbound/shipment-instruction.consumer.ts");
  assert.match(consumer, /assertDuplicateMatches/);
});

test("ERP shipment goods issue always returns the source line correlation", async () => {
  const { GoodsIssueEventFactory } = await import("../dist/outbound/goods-issue-event.factory.js");
  const payload = new GoodsIssueEventFactory().fromShipmentInstruction({
    id: "0190f5f8-7c20-7000-8000-000000000011",
    itemId: "0190f5f8-7c20-7000-8000-000000000012",
    locationCode: "SHIP-01",
    quantity: "3.000",
    uom: "EA",
    shipmentInstructionNo: "SI-00000001",
    sourceLineId: "0190f5f8-7c20-7000-8000-000000000004",
    occurredAt: "2026-07-18T00:00:00.000Z",
  });
  assert.equal(payload.refType, "SHIPMENT_INSTRUCTION");
  assert.equal(payload.refId, "0190f5f8-7c20-7000-8000-000000000004");
  assert.equal(payload.refDoc, "SI-00000001");
});

test("stock allocation never exceeds remaining or available quantity", async () => {
  const { Prisma } = await import("../node_modules/.prisma-wms/client/index.js");
  const { availableQuantity, allocationQuantity } = await import("../dist/outbound/allocation-policy.js");
  const d = (value) => new Prisma.Decimal(value);
  assert.equal(availableQuantity(d("10"), d("3"), d("2")).toString(), "5");
  assert.equal(availableQuantity(d("3"), d("3"), d("1")).toString(), "0");
  assert.equal(allocationQuantity(d("8"), d("5")).toString(), "5");
  assert.equal(allocationQuantity(d("2"), d("5")).toString(), "2");
});

test("G2-2 keeps ledger append-only and blocks unapproved FIFO/FEFO allocation", async () => {
  const [schema, allocation, migration] = await Promise.all([
    read("../prisma/schema.prisma"),
    read("../src/outbound/allocation.service.ts"),
    read("../db/migrations/002_wms_inventory_allocation.sql"),
  ]);
  assert.match(schema, /model StockLedgerEntry/);
  assert.match(schema, /model StockAllocation/);
  assert.match(allocation, /lotPolicy !== "NONE"/);
  assert.match(migration, /CHECK \(allocated \+ hold <= on_hand\)/);
});

test("development preview is disabled in production and exercises the vertical flow", async () => {
  const [main, preview] = await Promise.all([read("../src/main.ts"), read("../src/preview.controller.ts")]);
  assert.match(main, /NODE_ENV !== "production"/);
  assert.match(main, /response\.redirect\(302, "\/api\/v1\/preview"\)/);
  assert.match(preview, /NODE_ENV === "production"/);
  assert.match(preview, /\/goods-receipts/);
  assert.match(preview, /erp-shipment-instruction-issued/);
  assert.match(preview, /\/allocate/);
  assert.match(preview, /개발 검증 전용/);
});

test("MDM Item projection gates receipt and outbound by ACTIVE status and base UOM", async () => {
  const [schema, consumer, receipt, outbound, preview] = await Promise.all([
    read("../prisma/schema.prisma"),
    read("../src/master-data/item-reference.consumer.ts"),
    read("../src/inbound/goods-receipt.service.ts"),
    read("../src/outbound/shipment-instruction.consumer.ts"),
    read("../src/preview.controller.ts"),
  ]);
  assert.match(schema, /model ItemReference/);
  assert.match(consumer, /MDM_EVENT_TYPES\.ITEM_DEACTIVATED/);
  assert.match(receipt, /assertActiveItems/);
  assert.match(outbound, /assertActiveItems/);
  assert.match(preview, /internal\/events\/mdm-item-upserted/);
});

test("Goods Issue atomically decrements stock and emits ERP-correlated WMS Event", async () => {
  const [fulfillment, migration, preview] = await Promise.all([
    read("../src/outbound/fulfillment.service.ts"),
    read("../db/migrations/004_wms_picking_goods_issue.sql"),
    read("../src/preview.controller.ts"),
  ]);
  assert.match(fulfillment, /onHand:\s*\{ decrement: quantity \}/);
  assert.match(fulfillment, /movementType:\s*"ISSUE"/);
  assert.match(fulfillment, /WMS_EVENT_TYPES\.GOODS_ISSUE_RECORDED/);
  assert.match(fulfillment, /sourceLineId:\s*line\.sourceLineId/);
  assert.match(migration, /issued_qty <= picked_qty/);
  assert.match(preview, /\/picks/);
  assert.match(preview, /\/goods-issues/);
});

test("dev HTTP Outbox Relay marks only successful delivery and is forbidden in production", async () => {
  const relay = await read("../src/common/outbox-relay.service.ts");
  assert.match(relay, /response\.ok/);
  assert.match(relay, /publishedAt:\s*new Date\(\)/);
  assert.match(relay, /attempts:\s*\{ increment: 1 \}/);
  const { loadAppConfig } = await import("../dist/config/app-config.js");
  assert.throws(() => loadAppConfig({ NODE_ENV: "production", AUTH_MODE: "oidc", OUTBOX_TRANSPORT: "http", OUTBOX_HTTP_GOODS_ISSUE_URL: "http://erp/internal" }), /forbidden in production/);
  assert.throws(() => loadAppConfig({ AUTH_MODE: "dual", OUTBOX_TRANSPORT: "http" }), /OUTBOX_HTTP_GOODS_ISSUE_URL/);
  assert.throws(() => loadAppConfig({ NODE_ENV: "production", AUTH_MODE: "oidc", OUTBOX_TRANSPORT: "log" }), /ARCHIVE_URL/);
});

test("Event Archive retry never changes WMS business delivery state", async () => {
  const previousUrl = process.env.ARCHIVE_URL;
  const previousTokenUrl = process.env.ARCHIVE_TOKEN_URL;
  const previousClientId = process.env.ARCHIVE_CLIENT_ID;
  const previousClientSecret = process.env.ARCHIVE_CLIENT_SECRET;
  const previousFetch = globalThis.fetch;
  process.env.ARCHIVE_URL = "http://127.0.0.1:4050/api/v1/internal/events/archive";
  process.env.ARCHIVE_TOKEN_URL = "http://127.0.0.1:8081/token";
  process.env.ARCHIVE_CLIENT_ID = "test-client";
  process.env.ARCHIVE_CLIENT_SECRET = "test-secret";
  const event = { id: "0190f5f8-7c20-7000-8000-000000000102", payload: { id: "0190f5f8-7c20-7000-8000-000000000102" }, archivedAt: null, createdAt: new Date() };
  const updates = [];
  const prisma = { outbox: { findMany: async () => [event], updateMany: async (input) => { updates.push(input); return { count: 1 }; } } };
  try {
    const { OutboxRelay } = await import("../dist/common/outbox-relay.service.js");
    const relay = new OutboxRelay(prisma);
    globalThis.fetch = async () => ({ ok: false, status: 503 });
    assert.equal(await relay.flushArchiveBatch(), 0);
    assert.equal(updates.length, 0);
    globalThis.fetch = async (url) => String(url).includes("/token") ? ({ ok: true, json: async () => ({ access_token: "test-token", expires_in: 60 }) }) : ({ ok: true, status: 200 });
    assert.equal(await relay.flushArchiveBatch(), 1);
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

test("dev HTTP Outbox Relay retries failures and publishes only a successful retry", async () => {
  const previousTransport = process.env.OUTBOX_TRANSPORT;
  const previousUrl = process.env.OUTBOX_HTTP_GOODS_ISSUE_URL;
  const previousFetch = globalThis.fetch;
  process.env.OUTBOX_TRANSPORT = "http";
  process.env.OUTBOX_HTTP_GOODS_ISSUE_URL = "http://127.0.0.1:4020/api/v1/internal/events/wms-goods-issue";

  const event = {
    id: "0190f5f8-7c20-7000-8000-000000000101",
    type: "com.ax.wms.goods-issue.recorded.v1",
    payload: { id: "0190f5f8-7c20-7000-8000-000000000101", specversion: "1.0" },
    publishedAt: null,
    createdAt: new Date("2026-07-18T00:00:00.000Z"),
  };
  let published = false;
  let attempts = 0;
  const prisma = {
    outbox: {
      findMany: async () => published ? [] : [event],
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
    globalThis.fetch = async () => ({ ok: false, status: 503 });
    assert.equal(await relay.flushBatch(), 0);
    assert.equal(attempts, 1);
    assert.equal(published, false);

    globalThis.fetch = async () => ({ ok: true, status: 200 });
    assert.equal(await relay.flushBatch(), 1);
    assert.equal(attempts, 1);
    assert.equal(published, true);
  } finally {
    if (previousTransport === undefined) delete process.env.OUTBOX_TRANSPORT;
    else process.env.OUTBOX_TRANSPORT = previousTransport;
    if (previousUrl === undefined) delete process.env.OUTBOX_HTTP_GOODS_ISSUE_URL;
    else process.env.OUTBOX_HTTP_GOODS_ISSUE_URL = previousUrl;
    globalThis.fetch = previousFetch;
  }
});

test("G2-4 Cycle Count posts only approved safe differences as Stock Adjusted Events", async () => {
  const [schema, service, controller, migration] = await Promise.all([
    read("../prisma/schema.prisma"),
    read("../src/inventory/inventory-control.service.ts"),
    read("../src/inventory/inventory-control.controller.ts"),
    read("../db/migrations/005_wms_cycle_count_adjustment.sql"),
  ]);
  assert.match(schema, /model CycleCount/);
  assert.match(schema, /model StockAdjustment/);
  assert.match(service, /Stock changed after counting/);
  assert.match(service, /balance\.allocated\.plus\(balance\.hold\)/);
  assert.match(service, /if \(delta\.eq\(0\)\) continue/);
  assert.match(service, /WMS_EVENT_TYPES\.STOCK_ADJUSTED/);
  assert.match(controller, /@RequireRole\("supervisor"\)/);
  assert.match(migration, /qty_after = qty_before \+ delta/);
});

test("development preview renders six functional tabs with valid embedded JavaScript", async () => {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  try {
    const { PreviewController } = await import("../dist/preview.controller.js");
    const html = new PreviewController().render();
    const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    assert.ok(script);
    assert.doesNotThrow(() => new Function(script));
    for (const id of ["view-dashboard", "view-inbound", "view-inventory", "view-outbound", "view-control", "view-master"]) assert.match(html, new RegExp(`id="${id}"`));
    for (const action of ["submitReceipt", "generateSnapshot", "outboundAction", "submitCycleCount", "submitAdjustment", "submitWarehouse", "submitLocation"]) assert.match(html, new RegExp(`function ${action}`));
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});

test("G2-5 exposes the approved current stock snapshot and availableOnly contracts", async () => {
  const [controller, service, dto, contract] = await Promise.all([
    read("../src/inventory/inventory.controller.ts"),
    read("../src/inventory/inventory.service.ts"),
    read("../src/inventory/dto/inventory.dto.ts"),
    read("../../../../../AX-WMS/domains/core/contracts/openapi.yaml"),
  ]);
  assert.match(controller, /@Get\("stock\/snapshot"\)/);
  assert.match(service, /snapshotAt: new Date\(\)\.toISOString\(\)/);
  assert.match(service, /requestedTraceId \?\? uuidv7\(\)/);
  assert.match(service, /Historical asOf requires approved allocation and hold temporal ledgers/);
  assert.match(dto, /availableOnly\?: boolean/);
  assert.match(contract, /\/stock\/snapshot:/);
});

test("G3-1 readiness reports DB and Outbox state without treating backlog as DB failure", async () => {
  const { HealthController } = await import("../dist/health.controller.js");
  const response = { statusCode: 200, status(code) { this.statusCode = code; return this; } };
  const ready = new HealthController(
    { $queryRaw: async () => [{ "?column?": 1 }] },
    { getStatus: async () => ({ transport: "log", pending: 10, oldestCreatedAt: "2026-07-18T00:00:00.000Z", maxAttempts: 0 }) },
  );
  const result = await ready.readiness(response);
  assert.equal(result.status, "ready");
  assert.equal(result.checks.outbox.pending, 10);
  assert.equal(response.statusCode, 200);

  const failedResponse = { statusCode: 200, status(code) { this.statusCode = code; return this; } };
  const unavailable = new HealthController({ $queryRaw: async () => { throw new Error("db unavailable"); } }, { getStatus: async () => ({}) });
  const failed = await unavailable.readiness(failedResponse);
  assert.equal(failed.status, "not_ready");
  assert.equal(failedResponse.statusCode, 503);
});

test("G3-1 throttles unchanged log transport backlog warnings", async () => {
  const relay = await read("../src/common/outbox-relay.service.ts");
  assert.match(relay, /pending\.length !== this\.lastPendingCount/);
  assert.match(relay, /Date\.now\(\) - this\.lastWarningAt >= 60_000/);
  assert.match(relay, /outbox\.aggregate/);
  assert.match(relay, /maxAttempts/);
});

test("G3-5 permits a second Goods Issue only from picked PARTIALLY_ISSUED remainder", async () => {
  const [service, preview] = await Promise.all([
    read("../src/outbound/fulfillment.service.ts"),
    read("../src/preview.controller.ts"),
  ]);
  assert.match(service, /\["READY", "PARTIALLY_ISSUED"\]\.includes\(order\.status\)/);
  assert.match(service, /remaining\.gt\(line\.pickedQty\.minus\(line\.issuedQty\)\)/);
  assert.match(service, /completed \? "ISSUED" : "PARTIALLY_ISSUED"/);
  assert.match(preview, /\['READY','PARTIALLY_ISSUED'\]\.includes\(order\.status\)/);
});
