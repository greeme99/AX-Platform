// DATABASE_URL 풀 기본값(O1, DEC-QMS-WEB-040): 없으면 붙이고, 있으면 존중한다.
import assert from "node:assert/strict";
import test from "node:test";
import { withPoolDefaults } from "../dist/prisma/prisma.js";

test("adds connection_limit and pool_timeout when absent", () => {
  const u = new URL(withPoolDefaults("postgresql://u:p@localhost:5432/qms?schema=qms"));
  assert.equal(u.searchParams.get("connection_limit"), "10");
  assert.equal(u.searchParams.get("pool_timeout"), "30");
  assert.equal(u.searchParams.get("schema"), "qms");
});

test("keeps explicit values", () => {
  const u = new URL(withPoolDefaults("postgresql://u:p@localhost:5432/qms?pool_timeout=90&connection_limit=3"));
  assert.equal(u.searchParams.get("pool_timeout"), "90");
  assert.equal(u.searchParams.get("connection_limit"), "3");
});

test("undefined and malformed pass through", () => {
  assert.equal(withPoolDefaults(undefined), undefined);
  assert.equal(withPoolDefaults("not a url"), "not a url");
});
