// SPC 관리도(I-MR·X̄-R·p·np·c·u) 한계, Nelson 8규칙, 공정능력(Cp·Cpk·Pp·Ppk)을 외부 라이브러리 없이 순수 함수로 계산한다(DEC-QMS-WEB-017·018).
import { UnprocessableEntityException } from "@nestjs/common";

export const VARIABLE_CHARTS = ["IMR", "XBAR_R"] as const;
export const ATTRIBUTE_CHARTS = ["P", "NP", "C", "U"] as const;
export const SPC_ACTIONS = ["WARN", "NCR", "GATE"] as const;
export const ALL_RULES = [1, 2, 3, 4, 5, 6, 7, 8];
// 관리도에 그리는 최근 점(부분군) 수. ponytail: 한계는 이 창 전체로 매번 다시 계산한다(Phase I 방식), 고정 기준 한계가 필요하면 특성 설정에 centerLine·sigma를 추가한다.
export const SPC_WINDOW = 100;
// 한계가 의미를 갖기 전에는 규칙을 판정하지 않는다(점 또는 부분군 수).
export const MIN_POINTS = 10;

// AIAG SPC 매뉴얼 / ASTM E2587 관리도 상수(부분군 크기 n = 2..10).
export const CONTROL_CONSTANTS: Record<number, { A2: number; D3: number; D4: number; d2: number }> = {
  2: { A2: 1.88, D3: 0, D4: 3.267, d2: 1.128 },
  3: { A2: 1.023, D3: 0, D4: 2.574, d2: 1.693 },
  4: { A2: 0.729, D3: 0, D4: 2.282, d2: 2.059 },
  5: { A2: 0.577, D3: 0, D4: 2.114, d2: 2.326 },
  6: { A2: 0.483, D3: 0, D4: 2.004, d2: 2.534 },
  7: { A2: 0.419, D3: 0.076, D4: 1.924, d2: 2.704 },
  8: { A2: 0.373, D3: 0.136, D4: 1.864, d2: 2.847 },
  9: { A2: 0.337, D3: 0.184, D4: 1.816, d2: 2.97 },
  10: { A2: 0.308, D3: 0.223, D4: 1.777, d2: 3.078 },
};

export type SpcConfig = { enabled: boolean; chart: (typeof VARIABLE_CHARTS)[number]; subgroupSize?: number; action: (typeof SPC_ACTIONS)[number]; rules?: number[] };
export type Limits = { center: number; ucl: number; lcl: number };
export type SeriesItem = { measurementId: string; inspectionLotId: string; value: number; measuredAt: Date };
export type VariablePoint = { index: number; value: number; spread: number | null; measuredAt: string; inspectionLotId: string; measurementId: string; rules: number[] };
export type Capability = { n: number; mean: number; sigmaWithin: number; sigmaOverall: number; cp: number | null; cpk: number | null; pp: number | null; ppk: number | null };

const round = (value: number, digits = 4) => Math.round(value * 10 ** digits) / 10 ** digits;
const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

// 검사기준 특성의 SPC 설정을 검증한다. 수치 특성만, X̄-R은 부분군 2..10, 규칙은 1..8 중복 없이.
export function assertSpcConfig(characteristic: { code: string; valueType: string; spc?: SpcConfig }) {
  const spc = characteristic.spc;
  if (!spc?.enabled) return;
  if (characteristic.valueType !== "NUMERIC") throw new UnprocessableEntityException(`SPC requires a NUMERIC characteristic: ${characteristic.code}`);
  if (spc.chart === "XBAR_R" && !CONTROL_CONSTANTS[spc.subgroupSize ?? 0]) throw new UnprocessableEntityException(`X̄-R subgroup size must be 2 to 10: ${characteristic.code}`);
  const rules = spc.rules ?? ALL_RULES;
  if (rules.length === 0 || rules.some((rule) => !ALL_RULES.includes(rule)) || new Set(rules).size !== rules.length) throw new UnprocessableEntityException(`SPC rules must be distinct values 1 to 8: ${characteristic.code}`);
}

// 정정된 원 측정은 빼고 시간순으로 정렬한다(정정본이 원본을 대신한다).
export function effectiveSeries<T extends { id: string; correctsMeasurementId: string | null; measuredAt: Date; createdAt: Date }>(rows: T[]) {
  const corrected = new Set(rows.map((row) => row.correctsMeasurementId).filter(Boolean));
  return rows.filter((row) => !corrected.has(row.id)).sort((a, b) => a.measuredAt.getTime() - b.measuredAt.getTime() || a.createdAt.getTime() - b.createdAt.getTime());
}

// X̄-R 합리적 부분군: 같은 검사 Lot 안의 연속 측정 n개. 창이 밀려도 부분군 경계가 바뀌지 않는다. 덜 찬 부분군은 빼고, 마지막 측정 시각 순으로 정렬한다.
export function lotSubgroups(series: SeriesItem[], size: number) {
  const byLot = new Map<string, SeriesItem[]>();
  for (const item of series) byLot.set(item.inspectionLotId, [...(byLot.get(item.inspectionLotId) ?? []), item]);
  const groups: SeriesItem[][] = [];
  for (const items of byLot.values()) for (let start = 0; start + size <= items.length; start += size) groups.push(items.slice(start, start + size));
  const lastAt = (g: SeriesItem[]) => g[g.length - 1].measuredAt.getTime();
  return groups.sort((a, b) => lastAt(a) - lastAt(b));
}

// I-MR: σ = MR̄/d2(2). 개별값 관리도 한계 X̄ ± 3σ, 이동범위 관리도 상한 D4·MR̄.
export function imrLimits(values: number[]) {
  if (values.length < 2) return null;
  const ranges = values.slice(1).map((v, i) => Math.abs(v - values[i]));
  const mrBar = mean(ranges);
  const sigma = mrBar / CONTROL_CONSTANTS[2].d2;
  const center = mean(values);
  return { x: { center, ucl: center + 3 * sigma, lcl: center - 3 * sigma }, spread: { center: mrBar, ucl: CONTROL_CONSTANTS[2].D4 * mrBar, lcl: 0 }, sigma, sigmaWithin: sigma, ranges };
}

// X̄-R: 한계 X̿ ± A2·R̄, R 관리도 D3·R̄ ~ D4·R̄. 구역 판정용 σ(X̄) = A2·R̄/3, 공정능력용 σ = R̄/d2(n).
export function xbarRLimits(groups: number[][]) {
  if (groups.length < 2) return null;
  const k = CONTROL_CONSTANTS[groups[0].length];
  const means = groups.map(mean);
  const ranges = groups.map((g) => Math.max(...g) - Math.min(...g));
  const center = mean(means);
  const rBar = mean(ranges);
  return { x: { center, ucl: center + k.A2 * rBar, lcl: center - k.A2 * rBar }, spread: { center: rBar, ucl: k.D4 * rBar, lcl: k.D3 * rBar }, sigma: (k.A2 * rBar) / 3, sigmaWithin: rBar / k.d2, means, ranges };
}

// Nelson 8규칙. 각 점을 끝점으로 하는 창에서 판정하고 위반한 규칙 번호를 돌려준다.
export function nelson(values: number[], center: number, sigma: number, rules: number[] = ALL_RULES) {
  const hits = values.map(() => [] as number[]);
  if (!(sigma > 0)) return hits;
  const z = values.map((v) => (v - center) / sigma);
  const last = (i: number, n: number) => (i + 1 >= n ? z.slice(i + 1 - n, i + 1) : null);
  const raw = (i: number, n: number) => (i + 1 >= n ? values.slice(i + 1 - n, i + 1) : null);
  const checks: Record<number, (i: number) => boolean> = {
    1: (i) => Math.abs(z[i]) > 3,
    2: (i) => { const w = last(i, 9); return !!w && (w.every((v) => v > 0) || w.every((v) => v < 0)); },
    3: (i) => { const w = raw(i, 6); return !!w && (w.every((v, j) => j === 0 || v > w[j - 1]) || w.every((v, j) => j === 0 || v < w[j - 1])); },
    4: (i) => { const w = raw(i, 14); if (!w) return false; const d = w.slice(1).map((v, j) => Math.sign(v - w[j])); return d.every((s, j) => s !== 0 && (j === 0 || s === -d[j - 1])); },
    // 5·6은 현재 점이 패턴에 들어갈 때만 판정한다(Minitab 관례). 이미 지난 이탈점 때문에 정상 점이 다시 울리지 않게 한다.
    5: (i) => { const w = last(i, 3); return !!w && ((z[i] > 2 && w.filter((v) => v > 2).length >= 2) || (z[i] < -2 && w.filter((v) => v < -2).length >= 2)); },
    6: (i) => { const w = last(i, 5); return !!w && ((z[i] > 1 && w.filter((v) => v > 1).length >= 4) || (z[i] < -1 && w.filter((v) => v < -1).length >= 4)); },
    7: (i) => { const w = last(i, 15); return !!w && w.every((v) => Math.abs(v) < 1); },
    8: (i) => { const w = last(i, 8); return !!w && w.every((v) => Math.abs(v) > 1) && w.some((v) => v > 0) && w.some((v) => v < 0); },
  };
  values.forEach((_, i) => { for (const rule of rules) if (checks[rule](i)) hits[i].push(rule); });
  return hits;
}

// Cp·Cpk는 군내 σ, Pp·Ppk는 전체 표본 표준편차(n-1). 한쪽 규격만 있으면 Cp·Pp는 null.
export function capability(values: number[], sigmaWithin: number, lsl?: number, usl?: number): Capability | null {
  if (values.length < 2 || (lsl === undefined && usl === undefined)) return null;
  const mu = mean(values);
  const sigmaOverall = Math.sqrt(values.reduce((sum, v) => sum + (v - mu) ** 2, 0) / (values.length - 1));
  const index = (sigma: number) => {
    if (!(sigma > 0)) return { full: null, worst: null };
    const sides = [usl !== undefined ? (usl - mu) / (3 * sigma) : undefined, lsl !== undefined ? (mu - lsl) / (3 * sigma) : undefined].filter((v): v is number => v !== undefined);
    return { full: lsl !== undefined && usl !== undefined ? round((usl - lsl) / (6 * sigma), 3) : null, worst: round(Math.min(...sides), 3) };
  };
  const within = index(sigmaWithin);
  const overall = index(sigmaOverall);
  return { n: values.length, mean: round(mu), sigmaWithin: round(sigmaWithin), sigmaOverall: round(sigmaOverall), cp: within.full, cpk: within.worst, pp: overall.full, ppk: overall.worst };
}

// 수치 계열로 관리도 점·한계·규칙 위반을 만든다. 점이 MIN_POINTS 미만이면 규칙은 판정하지 않는다.
export function variableChart(series: SeriesItem[], config: Pick<SpcConfig, "chart" | "subgroupSize" | "rules">) {
  const rules = config.rules ?? ALL_RULES;
  if (config.chart === "XBAR_R") {
    const groups = lotSubgroups(series, config.subgroupSize ?? 5).slice(-SPC_WINDOW);
    const limits = xbarRLimits(groups.map((g) => g.map((item) => item.value)));
    if (!limits) return { points: [] as VariablePoint[], limits: null };
    const hits = groups.length >= MIN_POINTS ? nelson(limits.means, limits.x.center, limits.sigma, rules) : groups.map(() => []);
    const points = groups.map((g, i) => ({ index: i, value: round(limits.means[i]), spread: round(limits.ranges[i]), measuredAt: g[g.length - 1].measuredAt.toISOString(), inspectionLotId: g[g.length - 1].inspectionLotId, measurementId: g[g.length - 1].measurementId, rules: hits[i] }));
    return { points, limits, values: groups.flat().map((item) => item.value) };
  }
  const shown = series.slice(-SPC_WINDOW);
  const values = shown.map((item) => item.value);
  const limits = imrLimits(values);
  if (!limits) return { points: [] as VariablePoint[], limits: null };
  const hits = values.length >= MIN_POINTS ? nelson(values, limits.x.center, limits.sigma, rules) : values.map(() => []);
  const points = shown.map((item, i) => ({ index: i, value: item.value, spread: i === 0 ? null : round(limits.ranges[i - 1]), measuredAt: item.measuredAt.toISOString(), inspectionLotId: item.inspectionLotId, measurementId: item.measurementId, rules: hits[i] }));
  return { points, limits, values };
}

export type AttributeSample = { bucket: string; n: number; count: number };
export type AttributePoint = { bucket: string; n: number; count: number; value: number; ucl: number; lcl: number; outOfControl: boolean };

// 계수형 관리도. p·u는 표본 크기에 따라 한계가 점마다 달라진다. ponytail: 계수형은 Nelson 1규칙(한계 이탈)만 판정, 런 규칙은 표본 크기가 일정할 때 추가한다.
export function attributeChart(type: (typeof ATTRIBUTE_CHARTS)[number], samples: AttributeSample[]) {
  const used = samples.filter((s) => s.n > 0);
  const totalN = used.reduce((sum, s) => sum + s.n, 0);
  const totalCount = used.reduce((sum, s) => sum + s.count, 0);
  if (used.length === 0) return { center: 0, points: [] as AttributePoint[] };
  const bar = type === "C" ? totalCount / used.length : totalCount / totalN;
  const nBar = totalN / used.length;
  const center = type === "NP" ? nBar * bar : bar;
  const points = used.map((s) => {
    const value = type === "P" ? s.count / s.n : type === "U" ? s.count / s.n : s.count;
    const sigma = type === "P" ? Math.sqrt((bar * (1 - bar)) / s.n) : type === "NP" ? Math.sqrt(nBar * bar * (1 - bar)) : type === "C" ? Math.sqrt(bar) : Math.sqrt(bar / s.n);
    const ucl = type === "P" ? Math.min(1, center + 3 * sigma) : center + 3 * sigma;
    const lcl = Math.max(0, center - 3 * sigma);
    return { bucket: s.bucket, n: s.n, count: s.count, value: round(value), ucl: round(ucl), lcl: round(lcl), outOfControl: value > ucl + 1e-12 || value < lcl - 1e-12 };
  });
  return { center: round(center), points };
}

// 새 측정이 들어간 관리도 점에서 위반 규칙을 찾는다. X̄-R은 그 측정으로 부분군이 완성될 때만 판정한다.
export function evaluateMeasurement(series: SeriesItem[], config: SpcConfig, measurementId: string) {
  const chart = variableChart(series, config);
  if (!chart.limits) return null;
  const point = chart.points.find((p) => p.measurementId === measurementId);
  if (!point || point.rules.length === 0) return null;
  return { point, center: chart.limits.x.center, ucl: chart.limits.x.ucl, lcl: chart.limits.x.lcl };
}
