// 고객 불만 8D 단계 기한·순서 판정과 협력사 평가표 지표 계산을 순수 함수로 둔다(P6, DEC-QMS-WEB-030).
import { UnprocessableEntityException } from "@nestjs/common";

export const EIGHT_D = ["D0", "D1", "D2", "D3", "D4", "D5", "D6", "D7", "D8"] as const;
export type EightDStage = (typeof EIGHT_D)[number];
// 접수일 기준 단계 기한(일). 봉쇄(D3)까지 24시간, 근본 원인(D4) 10일, 종결(D8) 60일.
// ponytail: 고객 공통 고정 기한, 고객별 SLA가 필요해지면 고객 코드별 기한 표로 확장.
export const STAGE_DUE_DAYS: Record<EightDStage, number> = { D0: 1, D1: 1, D2: 1, D3: 1, D4: 10, D5: 15, D6: 30, D7: 45, D8: 60 };
export const STAGE_NAMES: Record<EightDStage, string> = {
  D0: "긴급 대응 계획", D1: "팀 구성", D2: "문제 기술", D3: "임시 봉쇄", D4: "근본 원인", D5: "영구 시정조치 선정", D6: "시정조치 실행·검증", D7: "재발 방지", D8: "종결·팀 인정",
};
const DAY = 86_400_000;

export type StageRecord = { summary: string; completedAt: string; completedBy: string };
export type StageMap = Partial<Record<EightDStage, StageRecord>>;
export type StageView = { stage: EightDStage; name: string; dueAt: string; completed: StageRecord | null; overdue: boolean };

export function stageTimeline(receivedAt: Date, stages: StageMap, now: Date): StageView[] {
  return EIGHT_D.map((stage) => {
    const dueAt = new Date(receivedAt.getTime() + STAGE_DUE_DAYS[stage] * DAY);
    const completed = stages[stage] ?? null;
    const doneAt = completed ? new Date(completed.completedAt) : now;
    return { stage, name: STAGE_NAMES[stage], dueAt: dueAt.toISOString(), completed, overdue: doneAt.getTime() > dueAt.getTime() };
  });
}

// 다음에 완료할 단계. 모두 끝났으면 null.
export function nextStage(stages: StageMap): EightDStage | null {
  return EIGHT_D.find((s) => !stages[s]) ?? null;
}

// 단계는 순서대로 한 번만 완료한다(완료 기록은 고치지 않는다).
export function assertNextStage(stages: StageMap, stage: EightDStage) {
  const next = nextStage(stages);
  if (!next) throw new UnprocessableEntityException("All 8D stages are already completed");
  if (stages[stage]) throw new UnprocessableEntityException(`${stage} is already completed`);
  if (stage !== next) throw new UnprocessableEntityException(`Complete ${next} before ${stage}`);
}

// 현재 단계(진행 중인 첫 미완료 단계)의 기한 초과 여부. 목록 표시용.
export function currentOverdue(receivedAt: Date, stages: StageMap, now: Date): { stage: EightDStage | null; dueAt: string | null; overdue: boolean } {
  const stage = nextStage(stages);
  if (!stage) return { stage: null, dueAt: null, overdue: false };
  const dueAt = new Date(receivedAt.getTime() + STAGE_DUE_DAYS[stage] * DAY);
  return { stage, dueAt: dueAt.toISOString(), overdue: now.getTime() > dueAt.getTime() };
}

// scarsDue: 기한 내 응답률 분모(응답했거나 기한이 지난 SCAR). 생략하면 scarsIssued.
export type SupplierInput = { receivedQty: number; nonconformingQty: number; lotsInspected: number; lotsRejected: number; scarsIssued: number; scarsDue?: number; scarsOnTime: number; scarsClosed: number };
export type SupplierScore = SupplierInput & { ppm: number | null; scarOnTimeRate: number | null; scarClosureRate: number | null; grade: "A" | "B" | "C" | null };

const ratio = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 1000 : null);

// 등급: PPM과 SCAR 대응으로 A/B/C. 판정할 수입 수량이 없으면 null.
// ponytail: 고정 임계값(A ≤ 500ppm·종결율 ≥ 90%, C > 5000ppm 또는 기한 내 응답 < 50%), 품목군별 목표 PPM이 생기면 기준표로 확장.
export function supplierScore(input: SupplierInput): SupplierScore {
  const ppm = input.receivedQty > 0 ? Math.round((input.nonconformingQty / input.receivedQty) * 1_000_000 * 10) / 10 : null;
  const scarOnTimeRate = ratio(input.scarsOnTime, input.scarsDue ?? input.scarsIssued);
  const scarClosureRate = ratio(input.scarsClosed, input.scarsIssued);
  let grade: SupplierScore["grade"] = null;
  if (ppm !== null) {
    if (ppm > 5000 || (scarOnTimeRate !== null && scarOnTimeRate < 0.5)) grade = "C";
    else if (ppm <= 500 && (scarClosureRate === null || scarClosureRate >= 0.9)) grade = "A";
    else grade = "B";
  }
  return { ...input, ppm, scarOnTimeRate, scarClosureRate, grade };
}

// 평가 기간 [from, to). 기본 최근 90일, 최대 366일(종료일 포함 선택은 to = 다음 날 0시이므로 367일 폭까지 허용).
export function scorecardRange(from?: string, to?: string, now = new Date()) {
  const end = to ? new Date(to) : now;
  const start = from ? new Date(from) : new Date(end.getTime() - 90 * DAY);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw new UnprocessableEntityException("from and to must be dates");
  if (start.getTime() >= end.getTime()) throw new UnprocessableEntityException("from must be before to");
  if (end.getTime() - start.getTime() > 367 * DAY) throw new UnprocessableEntityException("The scorecard period cannot exceed 366 days");
  return { start, end };
}
