// 내부감사 점검표 템플릿과 감사·지적·통합 조치 상태 규칙을 순수 함수로 둔다(P7, DEC-QMS-WEB-033).
// 템플릿 문항은 조항 번호와 자체 요약 질문이며 규격 원문을 옮기지 않는다.
// ponytail: 템플릿은 코드 상수(회사별 편집 없음), VDA 6.3 점수(0·4·6·8·10)·등급 산정 없음. 회사별 문항이 필요하면 DB 템플릿으로 옮긴다.
import { UnprocessableEntityException } from "@nestjs/common";

export const STANDARDS = ["ISO9001", "IATF16949", "VDA63"] as const;
export type Standard = (typeof STANDARDS)[number];
export const AUDIT_TYPES = ["SYSTEM", "PROCESS", "PRODUCT"] as const;
export const ITEM_RESULTS = ["CONFORM", "NONCONFORM", "OBSERVATION", "NA"] as const;
export type ItemResult = (typeof ITEM_RESULTS)[number];
export const GRADES = ["MAJOR", "MINOR", "OBSERVATION"] as const;
export type Grade = (typeof GRADES)[number];
export const ACTION_SOURCES = ["NCR", "AUDIT_FINDING", "COMPLAINT", "SCAR"] as const;
export type ActionSource = (typeof ACTION_SOURCES)[number];

type Item = [clause: string, question: string];
const T: Record<Standard, Item[]> = {
  ISO9001: [
    ["4.1", "조직 상황(내·외부 이슈)을 파악하고 검토하는가"],
    ["4.2", "이해관계자 요구사항을 식별하고 최신으로 유지하는가"],
    ["5.1", "경영자가 품질경영시스템의 책임을 지고 참여하는가"],
    ["6.1", "리스크와 기회를 식별하고 조치를 계획했는가"],
    ["6.2", "품질목표가 측정 가능하고 달성 계획이 있는가"],
    ["7.1.5", "측정 자원이 교정·검증되고 기록이 있는가"],
    ["7.2", "업무 수행자의 역량 기준과 교육 기록이 있는가"],
    ["7.5", "문서화된 정보가 승인·개정 관리되는가"],
    ["8.4", "외부 공급자를 평가·선정·모니터링하는가"],
    ["8.5.1", "생산이 관리 조건(작업표준·검사·설비) 아래 수행되는가"],
    ["8.7", "부적합 출력물을 식별·격리·처분하는가"],
    ["9.1", "성과를 모니터링·분석·평가하는가"],
    ["9.2", "내부감사 프로그램을 계획·실시하는가"],
    ["9.3", "경영검토를 정해진 입력·출력으로 실시하는가"],
    ["10.2", "부적합에 대해 원인 분석과 시정조치를 하고 효과를 확인하는가"],
  ],
  IATF16949: [
    ["7.1.5.1.1", "관리계획의 측정 시스템에 MSA를 실시했는가"],
    ["7.2.3", "내부 감사원의 역량 기준과 자격 기록이 있는가"],
    ["8.3.3.3", "특별특성을 식별하고 관리계획·작업표준에 표시했는가"],
    ["8.4.2.4", "공급자 성과(품질·납기·고객 영향)를 모니터링하는가"],
    ["8.5.1.1", "관리계획이 최신이며 공정과 일치하는가"],
    ["8.5.1.3", "작업 셋업 검증(초품 확인)을 기록하는가"],
    ["8.5.6.1", "공정 변경을 승인·검증 후 적용하는가"],
    ["8.7.1.4", "재작업을 승인된 절차와 기록으로 관리하는가"],
    ["9.2.2.2", "품질경영시스템 감사를 3년 주기로 전 프로세스에 실시하는가"],
    ["9.2.2.3", "제조 공정 감사를 교대조별로 실시하는가"],
    ["10.2.3", "문제 해결 방법(8D 등)을 정해 적용하는가"],
    ["10.2.4", "실수 방지(Error-proofing) 장치를 정하고 점검하는가"],
  ],
  VDA63: [
    ["P5.1", "공급자를 선정·승인하는 기준과 기록이 있는가"],
    ["P5.4", "공급자 성과를 평가하고 개선을 요구하는가"],
    ["P6.1.1", "공정 투입물(자재·정보)이 공정 시작 전에 확인되는가"],
    ["P6.2.1", "관리계획의 특성이 공정에서 점검되는가"],
    ["P6.2.3", "공정 이상 시 대응 규칙과 기록이 있는가"],
    ["P6.3.1", "작업자가 담당 공정의 품질 책임과 자격을 갖췄는가"],
    ["P6.4.1", "설비·지그가 보전·수명 관리되는가"],
    ["P6.4.3", "측정·시험 장비가 적합하고 교정되어 있는가"],
    ["P6.5.1", "공정 목표(PPM·Cpk 등)를 정하고 추적하는가"],
    ["P6.6.1", "부적합품을 식별·격리하고 원인을 분석하는가"],
    ["P7.1", "고객 요구사항(포장·라벨·출하)을 충족하는가"],
    ["P7.3", "고객 불만에 대해 기한 내 분석·조치하는가"],
  ],
};

export type ChecklistItem = { code: string; clause: string; question: string; result?: ItemResult; note?: string; answeredBy?: string; answeredAt?: string };

export function checklistFor(standard: Standard): ChecklistItem[] {
  return T[standard].map(([clause, question], i) => ({ code: `Q${String(i + 1).padStart(2, "0")}`, clause, question }));
}

// 완료(보고) 조건: 모든 문항 판정, 부적합 문항마다 MAJOR·MINOR 지적 1건 이상.
export function assertAuditComplete(checklist: ChecklistItem[], findings: { checklistCode: string | null; grade: string }[]) {
  const open = checklist.filter((i) => !i.result);
  if (open.length) throw new UnprocessableEntityException(`Checklist items not answered: ${open.map((i) => i.code).join(", ")}`);
  const covered = new Set(findings.filter((f) => f.grade !== "OBSERVATION").map((f) => f.checklistCode));
  const missing = checklist.filter((i) => i.result === "NONCONFORM" && !covered.has(i.code));
  if (missing.length) throw new UnprocessableEntityException(`Nonconforming items need a MAJOR or MINOR finding: ${missing.map((i) => i.code).join(", ")}`);
}

// 지적 종결: 미결(OPEN·COMPLETED) 조치가 없고, MAJOR·MINOR는 검증된 조치가 1건 이상.
export function assertFindingClosable(grade: string, actions: { status: string }[]) {
  if (actions.some((a) => a.status === "OPEN" || a.status === "COMPLETED")) throw new UnprocessableEntityException("All actions must be verified or cancelled before closing the finding");
  if (grade !== "OBSERVATION" && !actions.some((a) => a.status === "VERIFIED")) throw new UnprocessableEntityException(`A ${grade} finding needs at least one verified action`);
}
