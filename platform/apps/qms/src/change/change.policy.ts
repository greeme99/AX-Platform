// 4M 변경관리(DEC-QMS-WEB-044)의 순수 규칙: 영향 항목 판정 갱신·승인 요청/종결 전제·출처 검증·강화 검사 기간.
import { UnprocessableEntityException } from "@nestjs/common";

export const CATEGORIES = ["MAN", "MACHINE", "MATERIAL", "METHOD"] as const;
export const STATUSES = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "IN_IMPLEMENTATION", "CLOSED", "REJECTED", "CANCELLED"] as const;
export const ORIGINS = ["INTERNAL", "SUPPLIER"] as const;
export const ITEM_TYPES = ["INSPECTION_SPEC", "PFMEA", "CONTROL_PLAN", "RELIABILITY_PLAN", "DOCUMENT", "TRAINING_COURSE"] as const;
export const VERDICTS = ["PENDING", "REVISION_REQUIRED", "NO_IMPACT"] as const;
export type ItemType = (typeof ITEM_TYPES)[number];
export type Verdict = (typeof VERDICTS)[number];
// itemId: 영향 시점 항목(문서는 EFFECTIVE DocumentVersion, 교육은 과정). baseVersion: 교육 과정의 낙관적 버전(개정 판단용).
export type Impact = { key: string; itemType: ItemType; itemId: string; itemNo: string; revision: string | null; baseVersion?: number; verdict: Verdict; note?: string | null; newItemId?: string | null; newRevision?: string | null };

export const impactKey = (itemType: ItemType, itemId: string) => `${itemType}:${itemId}`;

// 판정 갱신(DRAFT). 모르는 키·중복 키는 422. PENDING으로 되돌릴 수는 없다(DTO가 막는다).
export function applyVerdicts(impacts: Impact[], updates: { key: string; verdict: Verdict; note?: string }[]): Impact[] {
  const seen = new Set<string>();
  const byKey = new Map(impacts.map((i) => [i.key, i]));
  for (const u of updates) {
    if (seen.has(u.key)) throw new UnprocessableEntityException(`Duplicate impact ${u.key}`);
    seen.add(u.key);
    if (!byKey.has(u.key)) throw new UnprocessableEntityException(`Unknown impact ${u.key}`);
  }
  const map = new Map(updates.map((u) => [u.key, u]));
  return impacts.map((i) => { const u = map.get(i.key); return u ? { ...i, verdict: u.verdict, note: u.note ?? null } : i; });
}

export function assertReadyToSubmit(impacts: Impact[]) {
  const pending = impacts.filter((i) => i.verdict === "PENDING");
  if (pending.length) throw new UnprocessableEntityException(`Impact verdict required: ${pending.map((i) => i.itemNo).join(", ")}`);
}

export function assertRevisionsLinked(impacts: Impact[]) {
  const open = impacts.filter((i) => i.verdict === "REVISION_REQUIRED" && !i.newItemId);
  if (open.length) throw new UnprocessableEntityException(`New revision not linked: ${open.map((i) => i.itemNo).join(", ")}`);
}

// 협력사 발생 4M은 협력사 코드 필수(QMS 담당자 대리 등록), 내부 발생에는 협력사 코드를 두지 않는다.
export function assertOrigin(origin: string, supplierCode?: string | null) {
  if (origin === "SUPPLIER" && !supplierCode) throw new UnprocessableEntityException("supplierCode is required for SUPPLIER origin");
  if (origin === "INTERNAL" && supplierCode) throw new UnprocessableEntityException("supplierCode is only for SUPPLIER origin");
}

// 강화 검사 기간: 시행 이후 합격 Lot 수가 N 이상이어야 종결. N 없으면 통과.
export function assertTightenedDone(passedLots: number, tightenedLots: number | null | undefined) {
  if (tightenedLots && passedLots < tightenedLots) throw new UnprocessableEntityException(`Tightened inspection period not finished: ${passedLots}/${tightenedLots} passed lots`);
}
