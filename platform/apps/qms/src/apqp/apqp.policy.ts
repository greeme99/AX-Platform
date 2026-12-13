// APQP·PPAP(DEC-QMS-WEB-046)의 순수 규칙: 표준 산출물 목록, 게이트 충족 판정, PPAP 18요소·제출 레벨 매트릭스, 증빙 참조 검증.
import { UnprocessableEntityException } from "@nestjs/common";

export const PHASES = [1, 2, 3, 4, 5] as const;
export const PHASE_NAMES: Record<number, string> = { 1: "계획", 2: "제품 설계", 3: "공정 설계", 4: "제품·공정 검증", 5: "피드백·개선" };
export type SystemType = "PFMEA" | "CONTROL_PLAN" | "FAI";
export type Deliverable = { key: string; phase: number; kind: "SYSTEM" | "DOCUMENT"; required: boolean; refType: "DOCUMENT" | "URL" | null; refId: string | null; refUri: string | null };

// 표준 산출물(회사별 편집 없음). SYSTEM은 같은 제품의 ACTIVE PFMEA·ACTIVE 관리계획·APPROVED FAI가 있으면 충족.
// ponytail: 산출물 목록 고정. 회사별 편집이 필요하면 별도 설정 모델로.
export const CATALOG: { key: string; phase: number; kind: "SYSTEM" | "DOCUMENT"; required: boolean; system?: SystemType }[] = [
  { key: "PROJECT_PLAN", phase: 1, kind: "DOCUMENT", required: true }, { key: "DESIGN_GOALS", phase: 1, kind: "DOCUMENT", required: true }, { key: "PRELIMINARY_BOM", phase: 1, kind: "DOCUMENT", required: false },
  { key: "DESIGN_REVIEW", phase: 2, kind: "DOCUMENT", required: true }, { key: "DRAWINGS_SPECS", phase: 2, kind: "DOCUMENT", required: true },
  { key: "PROCESS_FLOW", phase: 3, kind: "DOCUMENT", required: true }, { key: "PFMEA", phase: 3, kind: "SYSTEM", required: true, system: "PFMEA" }, { key: "CONTROL_PLAN", phase: 3, kind: "SYSTEM", required: true, system: "CONTROL_PLAN" },
  { key: "MSA_PLAN", phase: 4, kind: "DOCUMENT", required: false }, { key: "CAPABILITY_STUDY", phase: 4, kind: "DOCUMENT", required: true }, { key: "FAI", phase: 4, kind: "SYSTEM", required: true, system: "FAI" },
  { key: "LESSONS_LEARNED", phase: 5, kind: "DOCUMENT", required: true }, { key: "CUSTOMER_FEEDBACK", phase: 5, kind: "DOCUMENT", required: false },
];
export const DELIVERABLE_KEYS = CATALOG.map((c) => c.key);
export const newDeliverables = (): Deliverable[] => CATALOG.map((c) => ({ key: c.key, phase: c.phase, kind: c.kind, required: c.required, refType: null, refId: null, refUri: null }));

export const isHttpUrl = (v: string) => /^https?:\/\/\S+$/i.test(v);
// 증빙 참조 형태 검증(존재 확인은 서비스): DOCUMENT는 refId(UUID), URL은 http(s) refUri.
export function assertRef(refType: string, refId?: string | null, refUri?: string | null) {
  if (refType === "URL") { if (!refUri || !isHttpUrl(refUri)) throw new UnprocessableEntityException("refUri must be an http(s) URL"); }
  else if (refType === "DOCUMENT" || refType === "SYSTEM") { if (!refId) throw new UnprocessableEntityException(`refId is required for ${refType}`); }
  else throw new UnprocessableEntityException(`Unknown refType ${refType}`);
}

// 현재 단계 필수 산출물 중 미충족 키. SYSTEM 충족 여부는 호출자가 넘긴다.
export function missingForGate(deliverables: Deliverable[], phase: number, systemOk: Record<string, boolean>): string[] {
  return deliverables.filter((d) => d.phase === phase && d.required && !(d.kind === "SYSTEM" ? systemOk[d.key] : d.refType !== null)).map((d) => d.key);
}
export function assertGateReady(missing: string[], phase: number) {
  if (missing.length) throw new UnprocessableEntityException(`Phase ${phase} required deliverables missing: ${missing.join(", ")}`);
}

// ── PPAP 18요소 ──
export const PPAP_ELEMENTS = [
  "DESIGN_RECORDS", "ENGINEERING_CHANGE_DOCS", "CUSTOMER_ENGINEERING_APPROVAL", "DESIGN_FMEA", "PROCESS_FLOW_DIAGRAM", "PROCESS_FMEA", "CONTROL_PLAN", "MSA_STUDIES", "DIMENSIONAL_RESULTS",
  "MATERIAL_PERFORMANCE_TESTS", "INITIAL_PROCESS_STUDIES", "QUALIFIED_LAB_DOCUMENTATION", "APPEARANCE_APPROVAL_REPORT", "SAMPLE_PRODUCT", "MASTER_SAMPLE", "CHECKING_AIDS", "CUSTOMER_SPECIFIC_REQUIREMENTS", "PSW",
] as const;
export type Requirement = "SUBMIT" | "RETAIN" | "OPTIONAL";
const S = "SUBMIT", R = "RETAIN", O = "OPTIONAL";
// AIAG PPAP 4판 제출 레벨 표(요소 1~18 순서). 레벨 1: PSW(+외관 승인 대상)만 제출, 레벨 2: 제한 자료와 샘플, 레벨 3: 전체(기본), 레벨 4: PSW·고객 요구만 필수 나머지는 고객 지정(OPTIONAL), 레벨 5: 전체 제출 + 공급자 현장 검토.
// ponytail: 4판 표 고정(회사별 편집 없음). 레벨 5의 현장 검토는 기록하지 않는다.
export const LEVEL_MATRIX: Record<number, Requirement[]> = {
  1: [R, R, R, R, R, R, R, R, R, R, R, R, S, R, R, R, R, S],
  2: [S, S, R, R, R, R, R, R, S, S, R, S, S, S, R, R, R, S],
  3: [S, S, S, S, S, S, S, S, S, S, S, S, S, S, R, R, S, S],
  4: [O, O, O, O, O, O, O, O, O, O, O, O, O, O, O, O, S, S],
  5: [S, S, S, S, S, S, S, S, S, S, S, S, S, S, R, R, S, S],
};
// 해당 없음(N/A)을 사유와 함께 허용하는 요소: 2 설계 변경 문서, 3 고객 기술 승인, 4 설계 FMEA(DFMEA는 시스템 관리 제외), 10 재료·성능 시험, 12 인정 시험소, 13 외관 승인, 14 샘플, 17 고객 요구.
export const NA_ALLOWED = new Set([2, 3, 4, 10, 12, 13, 14, 17]);
// 시스템 기록으로 연결 가능한 요소와 대상. 6 PFMEA, 7 관리계획, 9 치수 결과(FAI).
export const SYSTEM_ELEMENTS: Record<number, SystemType> = { 6: "PFMEA", 7: "CONTROL_PLAN", 9: "FAI" };

export type PpapElement = { no: number; requirement: Requirement; notApplicable: boolean; note: string | null; refType: "SYSTEM" | "DOCUMENT" | "URL" | null; refId: string | null; refUri: string | null };
export function assertLevel(level: number) {
  if (!Number.isInteger(level) || level < 1 || level > 5) throw new UnprocessableEntityException("level must be 1..5");
}
export function newElements(level: number): PpapElement[] {
  assertLevel(level);
  return LEVEL_MATRIX[level].map((requirement, i) => ({ no: i + 1, requirement, notApplicable: false, note: null, refType: null, refId: null, refUri: null }));
}
// 레벨 변경: 요구 수준만 새 매트릭스로 바꾸고 입력한 증빙은 유지한다.
export function changeLevel(elements: PpapElement[], level: number): PpapElement[] {
  assertLevel(level);
  return elements.map((e) => ({ ...e, requirement: LEVEL_MATRIX[level][e.no - 1] }));
}

// 요소 갱신(DRAFT). 모르는·중복 요소 422, N/A는 허용 요소·사유(5자↑)만, N/A면 증빙을 비운다. SYSTEM은 허용 요소만.
export function applyElementUpdates(elements: PpapElement[], updates: { no: number; notApplicable?: boolean; note?: string; refType?: string | null; refId?: string | null; refUri?: string | null }[]): PpapElement[] {
  const seen = new Set<number>();
  const byNo = new Map(elements.map((e) => [e.no, e]));
  for (const u of updates) {
    if (!byNo.has(u.no)) throw new UnprocessableEntityException(`Unknown PPAP element ${u.no}`);
    if (seen.has(u.no)) throw new UnprocessableEntityException(`Duplicate PPAP element ${u.no}`);
    seen.add(u.no);
    const cur = byNo.get(u.no)!;
    if (u.notApplicable) {
      if (!NA_ALLOWED.has(u.no)) throw new UnprocessableEntityException(`Element ${u.no} cannot be marked not applicable`);
      if (!u.note || u.note.trim().length < 5) throw new UnprocessableEntityException(`Element ${u.no}: a note of at least 5 characters is required`);
      byNo.set(u.no, { ...cur, notApplicable: true, note: u.note.trim(), refType: null, refId: null, refUri: null });
      continue;
    }
    if (u.refType === null || u.refType === undefined) { byNo.set(u.no, { ...cur, notApplicable: false, note: u.note?.trim() || cur.note, refType: null, refId: null, refUri: null }); continue; }
    if (u.refType === "SYSTEM" && !SYSTEM_ELEMENTS[u.no]) throw new UnprocessableEntityException(`Element ${u.no} cannot reference a system record`);
    assertRef(u.refType, u.refId, u.refUri);
    byNo.set(u.no, { ...cur, notApplicable: false, note: u.note?.trim() || null, refType: u.refType as PpapElement["refType"], refId: u.refType === "URL" ? null : u.refId!, refUri: u.refType === "URL" ? u.refUri! : null });
  }
  return elements.map((e) => byNo.get(e.no)!);
}

// 제출 전제: 제출(SUBMIT) 요소는 증빙 또는 N/A(허용 요소)가 있어야 한다. 미충족 요소 번호 목록을 422로.
export function assertReadyToSubmit(elements: PpapElement[]) {
  const missing = elements.filter((e) => e.requirement === "SUBMIT" && !e.notApplicable && e.refType === null).map((e) => e.no);
  if (missing.length) throw new UnprocessableEntityException(`PPAP required elements missing evidence: ${missing.join(", ")}`);
}
