// Redis Streams RESP2 XADD 인코더 및 URL 파서 단위 테스트 (ADR-005·025 Phase 3).
import assert from "node:assert/strict";
import test from "node:test";
import { encodeXaddCommand, parseRedisUrl } from "../dist/common/redis-stream-publisher.js";

test("parseRedisUrl parses valid redis URL and rejects invalid values", () => {
  assert.deepEqual(parseRedisUrl("redis://127.0.0.1:16379"), { host: "127.0.0.1", port: 16379 });
  assert.deepEqual(parseRedisUrl("redis://localhost"), { host: "localhost", port: 6379 });
  assert.equal(parseRedisUrl(undefined), null);
  assert.equal(parseRedisUrl("http://127.0.0.1:16379"), null);
});

test("encodeXaddCommand produces valid RESP2 bulk array including UTF-8 byte length", () => {
  const buf = encodeXaddCommand("ax:events:mdm", "ev-1", "com.ax.mdm.item.created.v1", '{"name":"품목"}', 10000);
  const text = buf.toString("utf8");
  assert.ok(text.startsWith("*12\r\n$4\r\nXADD\r\n$13\r\nax:events:mdm\r\n"));
  assert.ok(text.includes("$8\r\nevent_id\r\n$4\r\nev-1\r\n"));
  // UTF-8 바이트 길이 확인: '{"name":"품목"}' = 17 bytes (한글 2글자 = 6 bytes)
  assert.ok(text.includes('$17\r\n{"name":"품목"}\r\n'));
});
