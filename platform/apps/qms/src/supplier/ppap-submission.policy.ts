// 협력사 PPAP 제출 접수 규칙(DEC-QMS-WEB-049-8). 순수 함수: DB·파일 접근 없음.
// 협력사가 자사 부품의 PPAP 18요소 증빙을 포털에서 올려 제출하고, 사내 승인자가 승인·조건부·반려를 결정한다(DEC-046 고객 제출과 방향이 반대).
// 요구 수준은 DEC-046의 제출 레벨 표를 그대로 쓴다. ponytail: 요소별 증빙은 파일만(시스템 기록 연결·URL 없음), 반려는 DRAFT로 되돌려 같은 건을 고쳐 재제출.
import { UnprocessableEntityException } from "@nestjs/common";
import { NA_ALLOWED, newElements, type Requirement } from "../apqp/apqp.policy";

export const PPAP_RESULTS = ["APPROVED", "INTERIM", "REJECTED"] as const;
export const MAX_FILES_PER_ELEMENT = 5;
export const MAX_FILES_PER_PPAP = 60;
export const MAX_OPEN_PPAP = 50; // 협력사당 작성·검토 중 제출 상한

export type SubmissionElement = { no: number; requirement: Requirement; notApplicable: boolean; note: string | null };

export function submissionElements(level: number): SubmissionElement[] {
  return newElements(level).map(({ no, requirement }) => ({ no, requirement, notApplicable: false, note: null }));
}

// 해당 없음 표시·해제. 허용 요소와 사유(5자↑)가 있어야 한다. 해제하면 사유를 비운다.
export function markNotApplicable(elements: SubmissionElement[], no: number, notApplicable: boolean, note?: string): SubmissionElement[] {
  const el = elements.find((e) => e.no === no);
  if (!el) throw new UnprocessableEntityException(`Unknown PPAP element ${no}`);
  if (notApplicable) {
    if (!NA_ALLOWED.has(no)) throw new UnprocessableEntityException(`Element ${no} cannot be marked not applicable`);
    if (!note || note.trim().length < 5) throw new UnprocessableEntityException(`Element ${no}: a note of at least 5 characters is required`);
  }
  return elements.map((e) => (e.no === no ? { ...e, notApplicable, note: notApplicable ? note!.trim() : null } : e));
}

// 제출 조건: 제출(SUBMIT) 요소마다 파일이 1개 이상이거나 해당 없음이어야 한다. 부족한 요소 번호를 돌려준다.
export function missingForSubmit(elements: SubmissionElement[], fileCounts: ReadonlyMap<number, number>): number[] {
  return elements.filter((e) => e.requirement === "SUBMIT" && !e.notApplicable && !(fileCounts.get(e.no) ?? 0)).map((e) => e.no);
}

// 저장 경로는 내용 해시로 정한다(원본 파일명 미사용, 다른 제출·회사와 섞이지 않음).
export function ppapFileKey(companyCode: string, ppapId: string, contentSha256: string): string {
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(companyCode) || !/^[0-9a-f-]{36}$/i.test(ppapId) || !/^[0-9a-f]{64}$/.test(contentSha256)) throw new UnprocessableEntityException("Invalid storage key");
  return `${companyCode}/supplier-ppap/${ppapId}/${contentSha256}.bin`;
}
