// 계측기 사용 가능 판정·유효 교정 결정과 MSA(Type 1 Cg·Cgk, Gage R&R ANOVA)를 외부 라이브러리 없이 순수 함수로 계산한다(DEC-QMS-WEB-017·019).
import { UnprocessableEntityException } from "@nestjs/common";

export const EQUIPMENT_STATUSES = ["ACTIVE", "OUT_OF_SERVICE", "RETIRED"] as const;
// P4b: 구분별로 게이트가 다르다. GAUGE만 교정 필수, JIG·FIXTURE는 사용 횟수 한도를 가질 수 있다.
export const EQUIPMENT_CATEGORIES = ["GAUGE", "PRODUCTION", "JIG", "FIXTURE"] as const;
export type EquipmentCategory = (typeof EQUIPMENT_CATEGORIES)[number];
export const CALIBRATION_RESULTS = ["PASS", "ADJUSTED", "FAIL"] as const;
export type CalibrationResult = (typeof CALIBRATION_RESULTS)[number];
export const MAINTENANCE_RESULTS = ["PASS", "FAIL"] as const;
const fail = (message: string): never => { throw new UnprocessableEntityException(message); };

// 정정된 원기록을 뺀 교정 중 가장 최근(교정일, 같으면 등록 순) 기록이 계측기의 현재 교정 상태다.
export type CalibrationRow = { id: string; calibratedAt: Date; createdAt: Date; result: string; dueAt: Date | null; correctsRecordId: string | null };
// 정정되지 않은 기록을 유효 순서(교정일, 같으면 등록 순) 오름차순으로.
function validInOrder<T extends CalibrationRow>(records: T[]): T[] {
  const corrected = new Set(records.map((r) => r.correctsRecordId).filter(Boolean));
  return records.filter((r) => !corrected.has(r.id)).sort((a, b) => a.calibratedAt.getTime() - b.calibratedAt.getTime() || a.createdAt.getTime() - b.createdAt.getTime());
}
export function effectiveCalibration<T extends CalibrationRow>(records: T[]): T | null {
  const valid = validInOrder(records);
  return valid[valid.length - 1] ?? null;
}

// 정정은 원기록의 자리를 바꾸지 못한다. 과거 합격을 최신 날짜로 정정해 그 뒤의 불합격을 덮는 것을 막는다.
export function correctionKeepsOrder(records: CalibrationRow[], targetId: string, calibratedAt: Date, now: Date): boolean {
  const valid = validInOrder(records);
  const before = valid.findIndex((r) => r.id === targetId);
  const after = validInOrder(valid.map((r) => (r.id === targetId ? { ...r, calibratedAt, createdAt: now } : r))).findIndex((r) => r.id === targetId);
  return before >= 0 && before === after;
}

// 불합격 교정별 영향 구간(ISO 9001 7.1.5.2): 직전 유효 합격(PASS·ADJUSTED) 교정일부터 다음 유효 합격 교정일 전까지. 최신 불합격이 앞.
// ADJUSTED는 조정 후 합격이므로 기준점이 된다. as-found 규격 이탈은 FAIL로 먼저 기록하는 것이 규약이다(DEC-QMS-WEB-026).
export type FailureWindow = { recordId: string; failedAt: Date; since: Date | null; until: Date | null };
export function failureWindows(records: CalibrationRow[]): FailureWindow[] {
  const valid = validInOrder(records);
  return valid.flatMap((r, i) => {
    if (r.result !== "FAIL") return [];
    const since = valid.slice(0, i).reverse().find((x) => x.result !== "FAIL")?.calibratedAt ?? null;
    const until = valid.slice(i + 1).find((x) => x.result !== "FAIL")?.calibratedAt ?? null;
    return [{ recordId: r.id, failedAt: r.calibratedAt, since, until }];
  }).reverse();
}

// 측정 시점에 설비를 쓸 수 있는지. 쓸 수 없으면 사유 문자열(422 본문), 쓸 수 있으면 null.
// 교정은 GAUGE만 요구한다. 보전은 보전 주기를 설정한 설비만, 수명은 사용 횟수 한도를 둔 설비만 본다.
export type EquipmentGate = {
  code: string; status: string; category?: string;
  calibrationResult: string | null; calibrationDueAt: Date | null;
  maintenanceIntervalDays?: number | null; maintenanceResult?: string | null; maintenanceDueAt?: Date | null;
  usageLimit?: number | null; usageCount?: number;
};
export function unusableReason(equipment: EquipmentGate, at: Date): string | null {
  const { code } = equipment;
  if (equipment.status !== "ACTIVE") return `Equipment ${code} is ${equipment.status}`;
  if ((equipment.category ?? "GAUGE") === "GAUGE") {
    if (!equipment.calibrationResult) return `Equipment ${code} has no calibration record`;
    if (equipment.calibrationResult === "FAIL") return `Equipment ${code} failed its last calibration`;
    if (!equipment.calibrationDueAt || equipment.calibrationDueAt.getTime() < at.getTime()) return `Equipment ${code} calibration is overdue (due ${equipment.calibrationDueAt?.toISOString() ?? "-"})`;
  }
  if (equipment.maintenanceIntervalDays != null) {
    if (!equipment.maintenanceResult) return `Equipment ${code} has no maintenance record`;
    if (equipment.maintenanceResult === "FAIL") return `Equipment ${code} failed its last maintenance`;
    if (!equipment.maintenanceDueAt || equipment.maintenanceDueAt.getTime() < at.getTime()) return `Equipment ${code} maintenance is overdue (due ${equipment.maintenanceDueAt?.toISOString() ?? "-"})`;
  }
  if (equipment.usageLimit != null && (equipment.usageCount ?? 0) >= equipment.usageLimit) return `Equipment ${code} reached its usage limit (${equipment.usageLimit})`;
  return null;
}

// 예방보전 만료일. 명시값이 없으면 점검일 + 보전 주기. FAIL이면 만료일 없음(즉시 사용 불가). 명시값은 교정과 같이 주기 + 하루까지만.
export function maintenanceDueAt(result: string, maintainedAt: Date, intervalDays: number, explicit?: Date): Date | null {
  if (result === "FAIL") { if (explicit) fail("A failed maintenance has no due date"); return null; }
  const byInterval = new Date(maintainedAt.getTime() + intervalDays * 86_400_000);
  if (explicit) {
    if (explicit.getTime() <= maintainedAt.getTime()) fail("dueAt must be after maintainedAt");
    if (explicit.getTime() > byInterval.getTime() + 86_400_000) fail("dueAt cannot exceed maintainedAt plus the maintenance interval");
    return explicit;
  }
  return byInterval;
}

// 교정 만료일. 불합격이면 만료일 없음(즉시 사용 불가). 명시값이 없으면 교정일 + 주기. 명시값은 주기보다 짧게만(하루 여유) 줄 수 있다.
export function calibrationDueAt(result: CalibrationResult, calibratedAt: Date, intervalDays: number, explicit?: Date): Date | null {
  if (result === "FAIL") { if (explicit) fail("A failed calibration has no due date"); return null; }
  const byInterval = new Date(calibratedAt.getTime() + intervalDays * 86_400_000);
  if (explicit) {
    if (explicit.getTime() <= calibratedAt.getTime()) fail("dueAt must be after calibratedAt");
    if (explicit.getTime() > byInterval.getTime() + 86_400_000) fail("dueAt cannot exceed calibratedAt plus the calibration interval");
    return explicit;
  }
  return byInterval;
}

// 통계 입력 크기 상한. 이보다 크면 제곱합이 부동소수 범위를 넘을 수 있다(측정값 DECIMAL 정수 14자리와 같은 규모).
const MAX_ABS_VALUE = 1e14;
const assertFinite = (values: number[]) => { if (values.some((v) => !Number.isFinite(v) || Math.abs(v) > MAX_ABS_VALUE)) fail(`values must be finite numbers within ±${MAX_ABS_VALUE}`); };

const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
// 자릿수를 주면 소수 자릿수, 아니면 유효숫자 7자리(정밀 계측기의 1e-6 이하 분산도 0으로 뭉개지지 않게).
const round = (v: number, digits?: number) => Number(digits === undefined ? v.toPrecision(7) : v.toFixed(digits));

// Type 1(VDA 5·Bosch Booklet 10): 기준 시편 반복 측정. Cg = 0.2T/6s, Cgk = (0.1T − |x̄ − 기준|)/3s, 둘 다 1.33 이상이면 적합.
export const TYPE1_MIN_SAMPLES = 25;
export const CAPABLE_INDEX = 1.33;
export function type1Study(input: { reference: number; tolerance: number; values: number[]; resolution?: number | null }) {
  const { reference, tolerance, values } = input;
  if (!(tolerance > 0)) fail("tolerance must be positive");
  if (values.length < TYPE1_MIN_SAMPLES) fail(`Type 1 study needs at least ${TYPE1_MIN_SAMPLES} repeated measurements`);
  assertFinite([...values, reference, tolerance]);
  const m = mean(values);
  const s = Math.sqrt(values.reduce((acc, x) => acc + (x - m) ** 2, 0) / (values.length - 1));
  if (s === 0) fail("Standard deviation is zero; the gauge resolution is too coarse for a Type 1 study");
  const bias = m - reference;
  const cg = (0.2 * tolerance) / (6 * s);
  const cgk = (0.1 * tolerance - Math.abs(bias)) / (3 * s);
  // ponytail: 편의 t 검정·%Var 보고는 생략(Cg·Cgk 판정만), 필요 시 같은 입력으로 추가.
  const resolutionOk = input.resolution ? input.resolution <= 0.05 * tolerance : null;
  return { n: values.length, mean: round(m), stdDev: round(s), bias: round(bias), cg: round(cg, 4), cgk: round(cgk, 4), resolutionOk, capable: cg >= CAPABLE_INDEX && cgk >= CAPABLE_INDEX && resolutionOk !== false };
}

// 정규화 불완전 베타 I_x(a,b) (Numerical Recipes betacf, Lentz 연분수). F 분포 상측 확률에만 쓴다.
function lnGamma(z: number): number {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let x = z, y = z, tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (const k of c) ser += k / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}
function betacf(a: number, b: number, x: number): number {
  const EPS = 3e-14, FPMIN = 1e-300;
  let c = 1, d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; ; m++) {
    if (m > 300) fail("F distribution did not converge for this design");
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN; c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN; d = 1 / d; h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN; c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN; d = 1 / d;
    const del = d * c; h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}
export function incompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b;
}
// F(d1, d2) 분포에서 P(F > f).
export const fUpperTail = (f: number, d1: number, d2: number) => (f <= 0 ? 1 : incompleteBeta(d2 / (d2 + d1 * f), d2 / 2, d1 / 2));

// Gage R&R 교차 설계 ANOVA(AIAG MSA 4판). 상호작용 p > 0.25면 오차에 합친다(AIAG·Minitab 관행).
export const GRR_MAX_VALUES = 3000;
export const INTERACTION_ALPHA = 0.25;
export type GrrObservation = { part: string; operator: string; value: number };
export function gageRnR(observations: GrrObservation[], tolerance?: number | null) {
  if (observations.length > GRR_MAX_VALUES) fail(`At most ${GRR_MAX_VALUES} observations`);
  assertFinite(observations.map((o) => o.value));
  if (tolerance !== undefined && tolerance !== null && !(tolerance > 0)) fail("tolerance must be positive");
  const parts = [...new Set(observations.map((o) => o.part))];
  const operators = [...new Set(observations.map((o) => o.operator))];
  const p = parts.length, o = operators.length;
  if (p < 2 || o < 2) fail("Gage R&R needs at least 2 parts and 2 operators");
  const cells = new Map<string, number[]>();
  for (const ob of observations) { const key = `${ob.operator}\u0000${ob.part}`; cells.set(key, [...(cells.get(key) ?? []), ob.value]); }
  const r = cells.get(`${operators[0]}\u0000${parts[0]}`)?.length ?? 0;
  if (r < 2 || cells.size !== p * o || [...cells.values()].some((v) => v.length !== r)) fail("Gage R&R needs a balanced design: every operator measures every part the same number of times (≥ 2)");

  const all = observations.map((x) => x.value);
  const grand = mean(all);
  const partMean = parts.map((pt) => mean(operators.flatMap((op) => cells.get(`${op}\u0000${pt}`)!)));
  const operatorMean = operators.map((op) => mean(parts.flatMap((pt) => cells.get(`${op}\u0000${pt}`)!)));
  const ssTotal = all.reduce((s, x) => s + (x - grand) ** 2, 0);
  const ssPart = o * r * partMean.reduce((s, m) => s + (m - grand) ** 2, 0);
  const ssOperator = p * r * operatorMean.reduce((s, m) => s + (m - grand) ** 2, 0);
  const ssError = [...cells.values()].reduce((s, v) => { const m = mean(v); return s + v.reduce((t, x) => t + (x - m) ** 2, 0); }, 0);
  const ssInteraction = Math.max(0, ssTotal - ssPart - ssOperator - ssError);
  const df = { part: p - 1, operator: o - 1, interaction: (p - 1) * (o - 1), error: p * o * (r - 1) };
  const ms = { part: ssPart / df.part, operator: ssOperator / df.operator, interaction: ssInteraction / df.interaction, error: ssError / df.error };
  const interactionF = ms.error > 0 ? ms.interaction / ms.error : 0;
  const interactionP = ms.error > 0 ? fUpperTail(interactionF, df.interaction, df.error) : 0;
  const pooled = interactionP > INTERACTION_ALPHA;

  let repeatability: number, operatorVar: number, interactionVar: number, partVar: number;
  if (pooled) {
    const msPooled = (ssInteraction + ssError) / (df.interaction + df.error);
    repeatability = msPooled; interactionVar = 0;
    operatorVar = Math.max(0, (ms.operator - msPooled) / (p * r));
    partVar = Math.max(0, (ms.part - msPooled) / (o * r));
  } else {
    repeatability = ms.error;
    interactionVar = Math.max(0, (ms.interaction - ms.error) / r);
    operatorVar = Math.max(0, (ms.operator - ms.interaction) / (p * r));
    partVar = Math.max(0, (ms.part - ms.interaction) / (o * r));
  }
  const reproducibility = operatorVar + interactionVar;
  const grr = repeatability + reproducibility;
  const total = grr + partVar;
  if (!(total > 0) || !Number.isFinite(total)) fail("Total variation is zero or out of range");
  const sd = (v: number) => Math.sqrt(v);
  const component = (variance: number) => ({ variance: round(variance), stdDev: round(sd(variance)), contributionPct: round((100 * variance) / total, 2), studyVarPct: round((100 * sd(variance)) / sd(total), 2), tolerancePct: tolerance ? round((100 * 6 * sd(variance)) / tolerance, 2) : null });
  const grrPct = (100 * sd(grr)) / sd(total);
  const grrTolPct = tolerance ? (100 * 6 * sd(grr)) / tolerance : null;
  // 판정은 %Study Var와 %Tolerance 중 나쁜 쪽(AIAG: 10% 이하 적합, 30% 이하 조건부). 구별 범주 수 ndc는 5 이상이어야 한다.
  const worst = Math.max(grrPct, grrTolPct ?? 0);
  const ndc = grr > 0 ? Math.max(1, Math.floor((1.41 * sd(partVar)) / sd(grr))) : null;
  const verdict = worst <= 10 && (ndc ?? 5) >= 5 ? "ACCEPTABLE" : worst <= 30 ? "CONDITIONAL" : "UNACCEPTABLE";
  return {
    parts: p, operators: o, trials: r,
    anova: {
      part: { df: df.part, ss: round(ssPart), ms: round(ms.part) },
      operator: { df: df.operator, ss: round(ssOperator), ms: round(ms.operator) },
      interaction: { df: df.interaction, ss: round(ssInteraction), ms: round(ms.interaction), f: round(interactionF, 4), p: round(interactionP, 4) },
      error: { df: df.error, ss: round(ssError), ms: round(ms.error) },
      total: { df: p * o * r - 1, ss: round(ssTotal) },
      interactionPooled: pooled,
    },
    components: { repeatability: component(repeatability), reproducibility: component(reproducibility), operator: component(operatorVar), interaction: component(interactionVar), grr: component(grr), part: component(partVar), total: component(total) },
    ndc, verdict,
  };
}
