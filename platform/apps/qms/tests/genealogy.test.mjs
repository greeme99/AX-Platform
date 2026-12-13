// 추적 연결의 정규화·자기참조 차단·그래프 구성과 계약 반영을 검증한다.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { assertLinkable, buildTraceGraph, normalizeRef } from "../dist/genealogy/genealogy.policy.js";

const ref = (sourceSystem, referenceType, referenceId) => ({ sourceSystem, referenceType, referenceId });
const row = (id, parent, child, depth) => ({ id, parentSystem: parent[0], parentType: parent[1], parentId: parent[2], childSystem: child[0], childType: child[1], childId: child[2], depth });

test("references are normalized but identifiers keep their case", () => {
  assert.deepEqual(normalizeRef(ref(" wms ", "lot", " L-889a ")), ref("WMS", "LOT", "L-889a"));
});

test("self links, blank fields and delimiter characters are rejected", () => {
  assert.throws(() => assertLinkable(ref("WMS", "SERIAL", "SN1"), ref("WMS", "SERIAL", "SN1")), /itself/);
  assert.throws(() => assertLinkable(ref("WMS", "SERIAL", ""), ref("WMS", "LOT", "L1")), /blank/);
  assert.throws(() => assertLinkable(ref("WMS", "SERIAL", "SN|1"), ref("WMS", "LOT", "L1")), /'\|'/);
  assert.doesNotThrow(() => assertLinkable(ref("WMS", "SERIAL", "SN1"), ref("WMS", "LOT", "L1")));
});

test("backward graph assigns the shallowest depth and reports truncation", () => {
  const sn = ["WMS", "SERIAL", "SN1"], pcb = ["MES", "LOT", "PCB-1"], cap = ["WMS", "LOT", "CAP-9"], resin = ["WMS", "LOT", "RESIN-3"];
  const rows = [row("a", sn, pcb, 1), row("b", pcb, cap, 2), row("c", sn, cap, 1), row("d", cap, resin, 3)];
  const graph = buildTraceGraph(ref(...sn), rows, "backward", 2);
  assert.equal(graph.truncated, true);
  assert.deepEqual(graph.nodes.map((n) => [n.ref.referenceId, n.depth]), [["SN1", 0], ["PCB-1", 1], ["CAP-9", 1]]);
  assert.deepEqual(graph.linkIds.sort(), ["a", "b", "c"]);
});

test("forward graph follows parents (where-used)", () => {
  const graph = buildTraceGraph(ref("WMS", "LOT", "CAP-9"), [row("b", ["MES", "LOT", "PCB-1"], ["WMS", "LOT", "CAP-9"], 1), row("a", ["WMS", "SERIAL", "SN1"], ["MES", "LOT", "PCB-1"], 2)], "forward", 10);
  assert.equal(graph.truncated, false);
  assert.deepEqual(graph.nodes.map((n) => n.ref.referenceId), ["CAP-9", "PCB-1", "SN1"]);
});

test("genealogy operations are registered separately from the 32 G0 operations", async () => {
  const controller = await readFile(new URL("../src/genealogy/genealogy.controller.ts", import.meta.url), "utf8");
  assert.equal([...controller.matchAll(/@(Get|Post)\(/g)].length, 3);
  assert.match(controller, /RequireQmsRole\("qms:inspector"\) create/);
  assert.match(controller, /RequireQmsRole\("qms:engineer"\) void/);
  const app = await readFile(new URL("../src/app.module.ts", import.meta.url), "utf8");
  assert.match(app, /GenealogyController/);
});
