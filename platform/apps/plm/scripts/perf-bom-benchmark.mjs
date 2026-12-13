// 9순위 비기능 검증: 10,000라인 다단계 EBOM 순환 검증(assertAcyclic) 및 정전개/역전개 성능 벤치마크 (목표 p95 < 5,000ms).
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { assertAcyclic } from "../dist/structures/product-structure.policy.js";

const LINES = 10_000;
const SAMPLES = 10;

// 10,000라인 다단계 BOM 그래프 생성 (Level 0 → Level 1 100개 → Level 2 각 100개 = 10,000 edges)
const edges = [];
const childrenMap = new Map();
const parentsMap = new Map();
const addEdge = (p, c) => {
  edges.push({ parentProductId: p, componentProductId: c });
  if (!childrenMap.has(p)) childrenMap.set(p, []);
  childrenMap.get(p).push(c);
  if (!parentsMap.has(c)) parentsMap.set(c, []);
  parentsMap.get(c).push(p);
};

for (let i = 1; i <= 100; i++) {
  const sub = `SUB-${i}`;
  addEdge("TOP-0", sub);
  for (let j = 1; j <= 99; j++) {
    addEdge(sub, `COMP-${i}-${j}`);
  }
}
assert.equal(edges.length, LINES);

const durations = [];
for (let s = 0; s < SAMPLES; s++) {
  const t0 = performance.now();
  // 1. 순환 검증 (10,000 edges)
  assertAcyclic("TOP-0", ["SUB-1", "SUB-100"], edges);
  // 2. 전체 정전개(BFS 10,000 nodes)
  let visited = 0;
  const queue = ["TOP-0"];
  while (queue.length > 0) {
    const cur = queue.shift();
    for (const next of childrenMap.get(cur) ?? []) {
      visited++;
      queue.push(next);
    }
  }
  assert.equal(visited, LINES);
  // 3. 리프 부품 역전개(Where-used)
  const path = [];
  let node = "COMP-50-50";
  while (parentsMap.has(node)) {
    node = parentsMap.get(node)[0];
    path.push(node);
  }
  assert.deepEqual(path, ["SUB-50", "TOP-0"]);
  durations.push(performance.now() - t0);
}

durations.sort((a, b) => a - b);
const p95 = durations[Math.min(durations.length - 1, Math.ceil(durations.length * 0.95) - 1)];
const result = {
  lines: LINES,
  samples: SAMPLES,
  minMs: Number(durations[0].toFixed(2)),
  p95Ms: Number(p95.toFixed(2)),
  slaTargetMs: 5000,
  passed: p95 < 5000,
};
console.log(JSON.stringify(result, null, 2));
assert.ok(result.passed, `p95 ${result.p95Ms}ms exceeded 5000ms SLA`);
