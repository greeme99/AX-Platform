// 협력사 감사(SQA) 점검표·완료·종결 규칙(DEC-QMS-WEB-049-7). 순수 함수: DB·외부 호출 없음.
// 문항은 자체 요약 질문이며 규격 원문을 옮기지 않는다.
// ponytail: 점검표는 코드 상수 1종(회사·협력사별 편집 없음). 필요하면 DB 템플릿으로 옮긴다.
export const SQA_RESULTS = ["CONFORM", "NONCONFORM", "OBSERVATION", "NA"] as const;
export const SQA_GRADES = ["MAJOR", "MINOR", "OBSERVATION"] as const;
export const MAX_SQA_FINDINGS = 100;
// auditNo는 SCAR 번호(S-<auditNo>-Fnn, 64자 이내)의 일부가 된다.
export const SQA_AUDIT_NO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

// answerers: 이 문항을 판정한 모든 사람(재판정으로 지워지지 않는다). 종결 직무분리에 쓴다.
export type SqaItem = { code: string; clause: string; question: string; result?: string; note?: string; answeredBy?: string; answeredAt?: string; answerers?: string[] };
export type SqaFinding = { no: string; checklistCode?: string; clause: string; grade: string; description: string; raisedBy: string; raisedAt: string; scarId?: string; scarNo?: string };

const T: [string, string][] = [
  ["8.4.1", "협력사가 자사의 공급자를 평가·선정하는 절차와 기록이 있는가"],
  ["8.5.1", "생산이 작업표준·검사·설비 관리 조건 아래 수행되는가"],
  ["7.1.5", "측정 장비가 교정되고 교정 기록이 유지되는가"],
  ["7.2", "작업자의 역량 기준과 교육 기록이 있는가"],
  ["8.5.2", "자재·제품이 로트 단위로 식별·추적되는가"],
  ["8.7", "부적합품을 식별·격리하고 처분하는가"],
  ["8.5.6", "공정·설비 변경을 승인·검증한 뒤 적용하는가"],
  ["10.2", "부적합에 원인 분석과 시정조치를 하고 효과를 확인하는가"],
  ["8.6", "출하 전 검사·시험 기록이 있고 합격 후에만 출하하는가"],
  ["9.1", "품질 성과(불량률·납기)를 모니터링하고 목표를 관리하는가"],
];
export const sqaChecklist = (): SqaItem[] => T.map(([clause, question], i) => ({ code: `Q${String(i + 1).padStart(2, "0")}`, clause, question }));

const hard = (f: { grade: string }) => f.grade !== "OBSERVATION";

// 완료 조건: 전 문항 판정, 부적합 문항마다 MAJOR·MINOR 지적 1건 이상. 문제가 없으면 null.
export function sqaIncomplete(list: SqaItem[], findings: SqaFinding[]): string | null {
  const open = list.filter((i) => !i.result);
  if (open.length) return `Checklist items not answered: ${open.map((i) => i.code).join(", ")}`;
  const covered = new Set(findings.filter(hard).map((f) => f.checklistCode));
  const missing = list.filter((i) => i.result === "NONCONFORM" && !covered.has(i.code));
  return missing.length ? `Nonconforming items need a MAJOR or MINOR finding: ${missing.map((i) => i.code).join(", ")}` : null;
}

// 종결 조건: MAJOR·MINOR 지적은 모두 SCAR로 전환됐고 그 SCAR가 종결됐다. 문제가 없으면 null.
export function sqaNotClosable(findings: SqaFinding[], scarStatus: Map<string, string>): string | null {
  const open = findings.filter(hard).filter((f) => !f.scarId || scarStatus.get(f.scarId) !== "CLOSED");
  return open.length ? `Findings without a closed SCAR: ${open.map((f) => f.no).join(", ")}` : null;
}
