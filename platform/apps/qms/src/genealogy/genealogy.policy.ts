// 추적 연결의 식별자 정규화·자기참조 차단과 재귀 조회 결과의 그래프 구성을 순수 함수로 고정한다.
export interface Ref { sourceSystem: string; referenceType: string; referenceId: string; }
export type Direction = "backward" | "forward";

export interface LinkRow {
  id: string; parentSystem: string; parentType: string; parentId: string;
  childSystem: string; childType: string; childId: string; depth: number;
}

// 시스템·유형은 대문자 코드로, 식별자는 앞뒤 공백만 제거한다(바코드 스캔 값의 대소문자는 보존).
export function normalizeRef(ref: Ref): Ref {
  return { sourceSystem: ref.sourceSystem.trim().toUpperCase(), referenceType: ref.referenceType.trim().toUpperCase(), referenceId: ref.referenceId.trim() };
}

export function refKey(ref: Ref): string {
  return `${ref.sourceSystem}|${ref.referenceType}|${ref.referenceId}`;
}

export function assertLinkable(parent: Ref, child: Ref) {
  for (const ref of [parent, child]) {
    if (!ref.sourceSystem || !ref.referenceType || !ref.referenceId) throw new Error("Reference fields must not be blank");
    if ([ref.sourceSystem, ref.referenceType, ref.referenceId].some((v) => v.includes("|"))) throw new Error("Reference fields must not contain '|'");
  }
  if (refKey(parent) === refKey(child)) throw new Error("A reference cannot be linked to itself");
}

const parentOf = (row: LinkRow): Ref => ({ sourceSystem: row.parentSystem, referenceType: row.parentType, referenceId: row.parentId });
const childOf = (row: LinkRow): Ref => ({ sourceSystem: row.childSystem, referenceType: row.childType, referenceId: row.childId });

// 재귀 CTE는 maxDepth+1까지 조회한다. 상한을 넘는 행이 있으면 truncated=true로 알리고 결과에서 제외한다.
export function buildTraceGraph(root: Ref, rows: LinkRow[], direction: Direction, maxDepth: number) {
  const truncated = rows.some((row) => row.depth > maxDepth);
  const kept = rows.filter((row) => row.depth <= maxDepth);
  const depthByKey = new Map<string, { ref: Ref; depth: number }>([[refKey(root), { ref: root, depth: 0 }]]);
  for (const row of [...kept].sort((a, b) => a.depth - b.depth)) {
    const next = direction === "backward" ? childOf(row) : parentOf(row);
    const key = refKey(next);
    if (!depthByKey.has(key)) depthByKey.set(key, { ref: next, depth: row.depth });
  }
  const nodes = [...depthByKey.values()].sort((a, b) => a.depth - b.depth || refKey(a.ref).localeCompare(refKey(b.ref)));
  return { truncated, nodes, linkIds: [...new Set(kept.map((row) => row.id))] };
}
