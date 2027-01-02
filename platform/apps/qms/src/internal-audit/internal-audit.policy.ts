// 내부감사(DEC-QMS-WEB-052) 계획·독립성 규칙. 순수 함수: DB·외부 호출 없음.
// ponytail: 점검표는 코드 상수 1종(2단계), 소속 부서는 감사 배정 때 입력받은 값을 믿는다(디렉터리에 부서 정보가 없음). 필요하면 디렉터리·HR 연계로 대체.
import { UnprocessableEntityException } from "@nestjs/common";

export const AUDIT_STATUSES = ["PLANNED", "IN_PROGRESS", "COMPLETED", "CLOSED", "CANCELLED"] as const;
// auditNo는 지적 번호(<auditNo>-Fnn)와 CAPA 참조의 일부가 된다.
export const AUDIT_NO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
export const AUDITORS_MAX = 10;
export interface Auditor { actorId: string; department: string }

export const normDept = (d: string) => d.trim().toUpperCase();

// 예정일은 YYYY-MM-DD 실제 날짜, 과거 1년 ~ 미래 3년.
export function assertPlannedDate(value: string, now: Date): Date {
  const d = new Date(value);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new UnprocessableEntityException("plannedDate is not a valid date");
  if (d.getTime() < now.getTime() - 366 * 86_400_000 || d.getTime() > now.getTime() + 3 * 366 * 86_400_000) throw new UnprocessableEntityException("plannedDate must be within the past year and the next three years");
  return d;
}

// 감사원 구성: 1~10명, 중복 불가, 팀장은 감사원 중 한 명, 누구도 대상 부서 소속이면 안 된다(자기 부서 감사 금지).
export function assertAuditors(auditeeDepartment: string, leadAuditorId: string, auditors: Auditor[]) {
  if (!auditors.length || auditors.length > AUDITORS_MAX) throw new UnprocessableEntityException(`An audit needs 1 to ${AUDITORS_MAX} auditors`);
  if (new Set(auditors.map((a) => a.actorId)).size !== auditors.length) throw new UnprocessableEntityException("Duplicate auditor");
  if (!auditors.some((a) => a.actorId === leadAuditorId)) throw new UnprocessableEntityException("The lead auditor must be one of the auditors");
  const own = auditors.filter((a) => normDept(a.department) === normDept(auditeeDepartment)).map((a) => a.actorId);
  if (own.length) throw new UnprocessableEntityException(`Auditors cannot audit their own department: ${own.join(", ")}`);
}

// ---- 2단계: 점검표·수행. 문항은 자체 요약 질문이며 규격 원문을 옮기지 않는다.
// ponytail: 점검표는 코드 상수 1종(편집·다중 템플릿 없음). 필요하면 DB 템플릿으로 옮긴다.
export const AUDIT_RESULTS = ["CONFORM", "NONCONFORM", "OBSERVATION", "NA"] as const;
export const AUDIT_GRADES = ["MAJOR", "MINOR", "OBSERVATION"] as const;
export const MAX_AUDIT_FINDINGS = 100;
// answerers: 이 문항을 판정한 모든 사람(재판정으로 지워지지 않는다). 4단계 검토 직무분리에 쓴다.
export type AuditItem = { code: string; clause: string; question: string; result?: string; note?: string; answeredBy?: string; answeredAt?: string; answerers?: string[] };
export type AuditFinding = { no: string; checklistCode?: string; clause: string; grade: string; description: string; raisedBy: string; raisedAt: string; capaId?: string };

const T: [string, string][] = [
  ["4.4", "품질 프로세스와 상호 관계가 정의되고 운영되는가"],
  ["5.3", "품질 관련 역할·책임·권한이 부여되고 알려져 있는가"],
  ["7.1.5", "측정 장비가 교정되고 교정 기록이 유지되는가"],
  ["7.2", "담당자의 역량 기준과 교육 기록이 있는가"],
  ["7.5", "문서화된 정보가 승인·배포·폐기 규칙대로 관리되는가"],
  ["8.5.1", "생산이 작업표준·검사·설비 관리 조건 아래 수행되는가"],
  ["8.5.2", "자재·제품이 로트 단위로 식별·추적되는가"],
  ["8.7", "부적합품을 식별·격리하고 처분하는가"],
  ["9.1", "품질 성과(불량률·고객 불만)를 모니터링하고 목표를 관리하는가"],
  ["10.2", "부적합에 원인 분석과 시정조치를 하고 효과를 확인하는가"],
];
export const auditChecklist = (): AuditItem[] => T.map(([clause, question], i) => ({ code: `Q${String(i + 1).padStart(2, "0")}`, clause, question }));

const hard = (f: { grade: string }) => f.grade !== "OBSERVATION";

// 수행 주체: 배정된 감사원만. 시작·완료는 팀장만.
export const isAuditor = (auditors: Auditor[], actorId: string) => auditors.some((a) => a.actorId === actorId);

// 완료 조건: 전 문항 판정, 부적합 문항마다 MAJOR·MINOR 지적 1건 이상. 문제가 없으면 null.
export function auditIncomplete(list: AuditItem[], findings: AuditFinding[]): string | null {
  const open = list.filter((i) => !i.result);
  if (open.length) return `Checklist items not answered: ${open.map((i) => i.code).join(", ")}`;
  const covered = new Set(findings.filter(hard).map((f) => f.checklistCode));
  const missing = list.filter((i) => i.result === "NONCONFORM" && !covered.has(i.code));
  return missing.length ? `Nonconforming items need a MAJOR or MINOR finding: ${missing.map((i) => i.code).join(", ")}` : null;
}

// ---- 4단계: 보고서·검토(종결).
export const AUDIT_CONCLUSIONS = ["EFFECTIVE", "NEEDS_IMPROVEMENT", "INEFFECTIVE"] as const;
export type AuditReport = { summary: string; conclusion: string; writtenBy: string; writtenAt: string };

// 종결 조건: MAJOR·MINOR 지적은 모두 CAPA로 전환됐고 그 CAPA가 종결됐다. 문제가 없으면 null.
export function auditNotClosable(findings: AuditFinding[], capaStatus: Map<string, string>): string | null {
  const open = findings.filter(hard).filter((f) => !f.capaId || capaStatus.get(f.capaId) !== "CLOSED");
  return open.length ? `Findings without a closed CAPA: ${open.map((f) => f.no).join(", ")}` : null;
}
