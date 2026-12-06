// P13 교육체계(자격 유효성 판정·필수 교육 미이수/만료 차단·문서 개정 재교육) 순수 정책을 고정한다.
import { UnprocessableEntityException } from "@nestjs/common";

export interface CourseRule { id: string; courseCode: string; targetRole: string; workCenter?: string | null; mandatory: boolean; status: string; }
export interface RecordState { courseId: string; status: string; expiresAt: Date; }

export function computeRecordStatus(record: Pick<RecordState, "status" | "expiresAt">, now = new Date()): "VALID" | "EXPIRED" | "RETRAINING_REQUIRED" {
  if (record.status === "RETRAINING_REQUIRED") return "RETRAINING_REQUIRED";
  return record.expiresAt.getTime() <= now.getTime() ? "EXPIRED" : "VALID";
}

export function evaluateQualification(
  courses: CourseRule[],
  records: RecordState[],
  roles: string[],
  workCenter?: string,
  now = new Date(),
) {
  const required = courses.filter(
    (c) =>
      c.status === "ACTIVE" &&
      c.mandatory &&
      roles.includes(c.targetRole) &&
      (!c.workCenter || !workCenter || c.workCenter === workCenter),
  );
  const missingCourseCodes: string[] = [];
  const expiredCourseCodes: string[] = [];
  const retrainingCourseCodes: string[] = [];

  for (const course of required) {
    const matching = records.filter((r) => r.courseId === course.id).sort((a, b) => b.expiresAt.getTime() - a.expiresAt.getTime());
    const latest = matching[0];
    if (!latest) {
      missingCourseCodes.push(course.courseCode);
      continue;
    }
    const status = computeRecordStatus(latest, now);
    if (status === "EXPIRED") expiredCourseCodes.push(course.courseCode);
    else if (status === "RETRAINING_REQUIRED") retrainingCourseCodes.push(course.courseCode);
  }

  return {
    qualified: missingCourseCodes.length === 0 && expiredCourseCodes.length === 0 && retrainingCourseCodes.length === 0,
    requiredCount: required.length,
    missingCourseCodes,
    expiredCourseCodes,
    retrainingCourseCodes,
  };
}

export function assertQualified(result: ReturnType<typeof evaluateQualification>) {
  if (!result.qualified) {
    const reasons = [
      result.missingCourseCodes.length ? `missing=[${result.missingCourseCodes.join(",")}]` : "",
      result.expiredCourseCodes.length ? `expired=[${result.expiredCourseCodes.join(",")}]` : "",
      result.retrainingCourseCodes.length ? `retraining=[${result.retrainingCourseCodes.join(",")}]` : "",
    ].filter(Boolean).join("; ");
    throw new UnprocessableEntityException(`Actor training qualification incomplete (${reasons})`);
  }
}
