// KS Q ISO 2859-1(1회 샘플링) 샘플 문자·샘플 크기·합격판정개수와 보통·까다로운·수월한 전환 규칙, 검사 주기를 순수 함수로 고정한다(DEC-QMS-WEB-017·025).
import { UnprocessableEntityException } from "@nestjs/common";

export const LEVELS = ["S1", "S2", "S3", "S4", "I", "II", "III"] as const;
export type Level = (typeof LEVELS)[number];
export const SEVERITIES = ["NORMAL", "TIGHTENED", "REDUCED", "DISCONTINUED"] as const;
export type Severity = (typeof SEVERITIES)[number];
// AQL은 0.010~10만 지원한다. 10 초과(100항목당 부적합수 전용) 열은 전자 조립 검사에서 쓰지 않는다. ponytail: 필요 시 표 열을 확장.
export const AQLS = ["0.010", "0.015", "0.025", "0.040", "0.065", "0.10", "0.15", "0.25", "0.40", "0.65", "1.0", "1.5", "2.5", "4.0", "6.5", "10"] as const;

// 표 1. Lot 크기 상한별 샘플 문자(행 = 2~8, 9~15, …, 500001 이상).
const LOT_UPPER = [8, 15, 25, 50, 90, 150, 280, 500, 1200, 3200, 10000, 35000, 150000, 500000, Infinity];
const LETTER_TABLE: Record<Level, string> = {
  S1: "AAAABBBBCCCCDDD", S2: "AAABBBCCCDDDEEE", S3: "AABBCCDDEEFFGGH", S4: "AABCCDEEFGGHJJK",
  I: "AABCCDEFGHJKLMN",
  II: "ABCDEFGHJKLMNPQ", III: "BCDEFGHJKLMNPQR",
};
export const LETTERS = "ABCDEFGHJKLMNPQRS";
// 표 2-A·2-B 샘플 크기(문자 A~R, 까다로운 검사만 S=3150), 표 2-C 수월한 검사 샘플 크기.
const NORMAL_N = [2, 3, 5, 8, 13, 20, 32, 50, 80, 125, 200, 315, 500, 800, 1250, 2000];
const TIGHTENED_N = [...NORMAL_N, 3150];
const REDUCED_N = [2, 2, 2, 3, 5, 8, 13, 20, 32, 50, 80, 125, 200, 315, 500, 800];

// 표 2는 "샘플 문자 1행 아래 = AQL 1열 왼쪽"인 대각 구조다. d = 행 + AQL 열 − 14로 칸을 정하고 화살표는 위·아래 첫 계획을 따른다.
type Cell = readonly [number, number] | "UP" | "DOWN";
const NORMAL_DIAGONAL: Cell[] = [[0, 1], "UP", "DOWN", [1, 2], [2, 3], [3, 4], [5, 6], [7, 8], [10, 11], [14, 15], [21, 22]];
const TIGHTENED_DIAGONAL: Cell[] = ["DOWN", [0, 1], "UP", "DOWN", [1, 2], [2, 3], [3, 4], [5, 6], [8, 9], [12, 13], [18, 19]];
// 수월한 검사 칸은 수월한 샘플 크기가 같은 보통 검사 행 기준 d로 찾는다.
const REDUCED_DIAGONAL: Cell[] = [[0, 1], "UP", "DOWN", [1, 2], [2, 3], [3, 4], [5, 6], [6, 7], [8, 9], [10, 11], [14, 15], [21, 22]];

export type SamplingConfig = { scheme: "ISO2859_1"; level: Level; aql: (typeof AQLS)[number]; everyMinutes?: number; everyUnits?: number };
export type SamplingPlan = { scheme: "ISO2859_1"; level: Level; aql: string; severity: Exclude<Severity, "DISCONTINUED">; lotSize: number; codeLetter: string; planLetter: string; sampleSize: number; ac: number; re: number; fullInspection: boolean };

export function codeLetter(lotSize: number, level: Level): string {
  if (!Number.isInteger(lotSize) || lotSize < 1) throw new UnprocessableEntityException("Lot size must be a positive integer");
  return LETTER_TABLE[level][LOT_UPPER.findIndex((upper) => lotSize <= upper)];
}

function cellAt(severity: Exclude<Severity, "DISCONTINUED">, row: number, aqlIndex: number): Cell {
  const diagonal = severity === "NORMAL" ? NORMAL_DIAGONAL : severity === "TIGHTENED" ? TIGHTENED_DIAGONAL : REDUCED_DIAGONAL;
  const d = (severity === "REDUCED" ? Math.max(0, row - 2) : row) + aqlIndex - 14;
  if (d < 0) return "DOWN";
  return d < diagonal.length ? diagonal[d] : "UP";
}

// 화살표 방향으로 첫 계획을 찾는다. 표 밖(첫 행의 ↑, 마지막 행의 ↓)이면 반대 방향의 첫 계획을 쓴다.
export function samplingPlan(lotSize: number, level: Level, aql: string, severity: Exclude<Severity, "DISCONTINUED">): SamplingPlan {
  const aqlIndex = AQLS.indexOf(aql as (typeof AQLS)[number]);
  if (aqlIndex < 0) throw new UnprocessableEntityException(`AQL must be one of ${AQLS.join(", ")}`);
  if (!LEVELS.includes(level)) throw new UnprocessableEntityException(`Inspection level must be one of ${LEVELS.join(", ")}`);
  const letter = codeLetter(lotSize, level);
  const sizes = severity === "NORMAL" ? NORMAL_N : severity === "TIGHTENED" ? TIGHTENED_N : REDUCED_N;
  const start = LETTERS.indexOf(letter);
  const walk = (step: number) => {
    for (let row = start + step; row >= 0 && row < sizes.length; row += step) { const cell = cellAt(severity, row, aqlIndex); if (typeof cell !== "string") return { row, cell }; }
    return null;
  };
  const here = cellAt(severity, start, aqlIndex);
  const found = typeof here !== "string" ? { row: start, cell: here } : walk(here === "UP" ? -1 : 1) ?? walk(here === "UP" ? 1 : -1);
  if (!found) throw new Error("Sampling table has no plan for this AQL");
  const sampleSize = sizes[found.row];
  return { scheme: "ISO2859_1", level, aql, severity, lotSize, codeLetter: letter, planLetter: LETTERS[found.row], sampleSize: Math.min(sampleSize, lotSize), ac: found.cell[0], re: found.cell[1], fullInspection: sampleSize >= lotSize };
}

export function assertSamplingConfig(config: SamplingConfig | undefined) {
  if (!config) return;
  if (config.scheme !== "ISO2859_1") throw new UnprocessableEntityException("Sampling scheme must be ISO2859_1");
  samplingPlan(100, config.level, config.aql, "NORMAL");
}

// 전환 상태. recent는 보통 검사의 최근 5 Lot 합격 여부, tightenedRejected는 까다로운 검사 진입 후 불합격 누계다.
export type SwitchingState = { severity: Severity; recent: boolean[]; consecutiveAccepted: number; switchingScore: number; tightenedRejected: number };
export const INITIAL_STATE: SwitchingState = { severity: "NORMAL", recent: [], consecutiveAccepted: 0, switchingScore: 0, tightenedRejected: 0 };
export type LotOutcome = { accepted: boolean; ac: number; nonconforming: number; acOneStepTighter: number | null };
const fresh = (severity: Severity): SwitchingState => ({ ...INITIAL_STATE, severity });

// ISO 2859-1:1999 9.3. 보통→까다로운(연속 5 Lot 이내 2 Lot 불합격), 까다로운→보통(연속 5 Lot 합격),
// 까다로운 불합격 누계 5 → 검사 중지, 수월한→보통(1 Lot 불합격). 보통→수월한은 전환 점수 30 이상에서 책임자 승인으로만(transition).
export function nextState(state: SwitchingState, outcome: LotOutcome): SwitchingState {
  if (state.severity === "DISCONTINUED") return state;
  if (state.severity === "REDUCED") return outcome.accepted ? { ...state, consecutiveAccepted: state.consecutiveAccepted + 1 } : fresh("NORMAL");
  if (state.severity === "TIGHTENED") {
    if (!outcome.accepted) return state.tightenedRejected + 1 >= 5 ? { ...fresh("DISCONTINUED"), tightenedRejected: state.tightenedRejected + 1 } : { ...state, consecutiveAccepted: 0, tightenedRejected: state.tightenedRejected + 1 };
    return state.consecutiveAccepted + 1 >= 5 ? fresh("NORMAL") : { ...state, consecutiveAccepted: state.consecutiveAccepted + 1 };
  }
  const recent = [...state.recent, outcome.accepted].slice(-5);
  if (recent.filter((accepted) => !accepted).length >= 2) return fresh("TIGHTENED");
  // 전환 점수(9.3.3.2). Ac ≥ 2면 한 단계 엄격한 AQL로도 합격일 때 +3, Ac 0·1이면 합격 시 +2, 그 외 0으로 초기화.
  const score = !outcome.accepted ? 0
    : outcome.ac >= 2 ? (outcome.acOneStepTighter !== null && outcome.nonconforming <= outcome.acOneStepTighter ? state.switchingScore + 3 : 0)
      : state.switchingScore + 2;
  return { ...state, recent, consecutiveAccepted: outcome.accepted ? state.consecutiveAccepted + 1 : 0, switchingScore: score };
}

export const REDUCED_SCORE = 30;
// 수동 전환. 보통→수월한(점수 30 이상, 생산 안정 확인), 수월한→보통(생산 불규칙 등 언제든), 중지→까다로운(공급자 시정조치 후 재개).
export function manualTransition(state: SwitchingState, to: Severity): SwitchingState {
  if (state.severity === "NORMAL" && to === "REDUCED") {
    if (state.switchingScore < REDUCED_SCORE) throw new UnprocessableEntityException(`Switching score ${state.switchingScore} is below ${REDUCED_SCORE}`);
    return fresh("REDUCED");
  }
  if (state.severity === "REDUCED" && to === "NORMAL") return fresh("NORMAL");
  if (state.severity === "DISCONTINUED" && to === "TIGHTENED") return fresh("TIGHTENED");
  throw new UnprocessableEntityException(`Transition ${state.severity} → ${to} is not allowed manually`);
}

// 같은 샘플 크기에서 AQL 한 단계 엄격한 합격판정개수(전환 점수용). 화살표 칸이면 null.
export function acOneStepTighter(plan: SamplingPlan): number | null {
  const aqlIndex = AQLS.indexOf(plan.aql as (typeof AQLS)[number]);
  if (aqlIndex <= 0) return null;
  const cell = cellAt("NORMAL", LETTERS.indexOf(plan.planLetter), aqlIndex - 1);
  return typeof cell === "string" ? null : cell[0];
}

// 검사 주기. 마지막 검사 Lot 시각·생산 수량 기준으로 다음 검사 시점을 계산한다. 생산 수량은 MES 소유라 호출자가 넘긴다.
export function schedule(config: Pick<SamplingConfig, "everyMinutes" | "everyUnits">, lastAt: Date | null, now: Date, producedSinceLast?: number) {
  const nextDueAt = config.everyMinutes && lastAt ? new Date(lastAt.getTime() + config.everyMinutes * 60_000) : null;
  const dueByTime = !!config.everyMinutes && (!lastAt || (nextDueAt as Date).getTime() <= now.getTime());
  const dueByUnits = !!config.everyUnits && producedSinceLast !== undefined && producedSinceLast >= config.everyUnits;
  return { lastAt, nextDueAt, dueByTime, dueByUnits, due: dueByTime || dueByUnits, unitsRemaining: config.everyUnits && producedSinceLast !== undefined ? Math.max(0, config.everyUnits - producedSinceLast) : null };
}
