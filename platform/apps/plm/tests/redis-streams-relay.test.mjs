// ADR-005 Redis Streams Outbox Transport 설정 및 발행 검증.
import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";
import { loadAppConfig } from "../dist/config/app-config.js";
import { publishToRedisStream } from "../dist/common/redis-streams.publisher.js";

test("accepts redis Outbox transport when REDIS_URL is configured and rejects when missing", () => {
  assert.throws(
    () => loadAppConfig({ OUTBOX_TRANSPORT: "redis" }),
    /REDIS_URL is required/,
  );
  const cfg = loadAppConfig({ OUTBOX_TRANSPORT: "redis", REDIS_URL: "redis://127.0.0.1:16379" });
  assert.equal(cfg.outboxTransport, "redis");
  assert.equal(cfg.redisStreamKey, "ax:events:plm");
});

test("publishToRedisStream sends RESP XADD command and parses stream ID", async () => {
  let received = "";
  const server = net.createServer((socket) => {
    socket.on("data", (chunk) => {
      received += chunk.toString("utf8");
      socket.write("$15\r\n1733500000000-0\r\n");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const streamId = await publishToRedisStream(`redis://127.0.0.1:${port}`, "ax:events:plm", {
      id: "evt-1",
      type: "com.ax.plm.revision.released.v1",
      payload: "{}",
    });
    assert.equal(streamId, "1733500000000-0");
    assert.match(received, /XADD/);
    assert.match(received, /ax:events:plm/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
