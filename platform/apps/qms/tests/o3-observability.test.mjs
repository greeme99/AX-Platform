// O3 관측 미들웨어(X-Request-Id 전파·구조화 JSON 로그·비밀값 비노출) 단위 테스트.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { requestContextMiddleware } from "../dist/common/request-context.middleware.js";

test("O3: requestContextMiddleware propagates safe X-Request-Id and logs structured JSON without query/secrets", () => {
  const headers = {};
  const logs = [];
  const req = {
    method: "GET",
    originalUrl: "/api/v1/health/ready?token=super-secret",
    header: (name) => (name.toLowerCase() === "x-request-id" ? "req-o3-trace-01" : "Bearer secret-jwt"),
  };
  const res = Object.assign(new EventEmitter(), {
    statusCode: 200,
    setHeader: (k, v) => { headers[k] = v; },
  });
  let calledNext = false;
  requestContextMiddleware(req, res, () => { calledNext = true; }, (line) => logs.push(line));
  assert.equal(calledNext, true);
  assert.equal(headers["X-Request-Id"], "req-o3-trace-01");
  res.emit("finish");
  assert.equal(logs.length, 1);
  const parsed = JSON.parse(logs[0]);
  assert.equal(parsed.requestId, "req-o3-trace-01");
  assert.equal(parsed.path, "/api/v1/health/ready");
  assert.equal(logs[0].includes("super-secret"), false);
  assert.equal(logs[0].includes("secret-jwt"), false);
});

test("O3: requestContextMiddleware replaces unsafe or missing X-Request-Id with UUID", () => {
  const headers = {};
  const req = { method: "POST", originalUrl: "/api/v1/capas", header: () => "bad id\r\n" };
  const res = Object.assign(new EventEmitter(), { statusCode: 201, setHeader: (k, v) => { headers[k] = v; } });
  requestContextMiddleware(req, res, () => {}, () => {});
  assert.match(headers["X-Request-Id"], /^[0-9a-f-]{36}$/i);
});
