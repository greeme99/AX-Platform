// EBOM Decimal 문자열과 중첩 Line 입력 경계를 실행 검증한다.
import "reflect-metadata";
import assert from "node:assert/strict";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import test from "node:test";
import { CreateStructureDto } from "../dist/structures/dto/structure.dto.js";

const base = {
  structureVersion: "1",
  effectiveFrom: "2026-07-18",
  lines: [{
    sequence: 10,
    componentProductId: "019b0000-0000-7000-8000-000000000001",
    quantity: "999999999.999999",
    scrapRate: "1.0000",
  }],
};

test("accepts Decimal(15,6) quantity and Decimal(5,4) scrap boundaries", async () => {
  assert.equal((await validate(plainToInstance(CreateStructureDto, base))).length, 0);
});

test("rejects zero or oversized quantity and scrap above one", async () => {
  for (const [quantity, scrapRate] of [["0", "0"], ["1000000000", "0"], ["1", "1.0001"]]) {
    const value = plainToInstance(CreateStructureDto, { ...base, lines: [{ ...base.lines[0], quantity, scrapRate }] });
    assert.ok((await validate(value)).length > 0);
  }
});
