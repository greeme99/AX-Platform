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
