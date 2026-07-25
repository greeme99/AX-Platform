// CRM 금액과 입력 경계가 OpenAPI 계약과 동일하게 적용되는지 검증한다.
import assert from "node:assert/strict";
import test from "node:test";
import { validate } from "class-validator";
import { CreateOpportunityDto } from "../dist/crm/crm.dto.js";

async function errorsFor(expectedAmount) {
  const dto = Object.assign(new CreateOpportunityDto(), { name: "Pilot", currency: "KRW", expectedAmount });
  return validate(dto);
}

test("opportunity amount accepts Decimal(18,4) business values", async () => {
  assert.equal((await errorsFor("12345678901234.1234")).length, 0);
  assert.equal((await errorsFor("0")).length, 0);
});

test("opportunity amount rejects negative and oversized values", async () => {
  assert.ok((await errorsFor("-1")).length > 0);
  assert.ok((await errorsFor("123456789012345.0000")).length > 0);
  assert.ok((await errorsFor("1.12345")).length > 0);
});
