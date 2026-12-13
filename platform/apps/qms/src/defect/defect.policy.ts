// 불량 코드 검증, 일괄 NCR 대상 검증, 첨부 저장 키, Pareto·추세 집계를 순수 함수로 고정한다.
import { BadRequestException, UnprocessableEntityException } from "@nestjs/common";

export const CATALOG_KINDS = ["DEFECT", "LOCATION"] as const;
export const PARETO_GROUPS = ["defectCode", "defectLocation", "sourceType", "severity"] as const;
export const TREND_BUCKETS = ["day", "week", "month"] as const;
export const UNCODED = "UNCODED";
export const MAX_BULK_REFERENCES = 200;
// 보안 검토 M1·M2. NCR당 첨부 개수와 분석 1회 적재 행 수 상한.
export const MAX_ATTACHMENTS_PER_NCR = 20;
export const MAX_ANALYTICS_ROWS = 50_000;
// 보안 검토 L1. 영향 수량은 0 이상 Decimal(18,6) 범위만 받는다.
export const QUANTITY = /^\d{1,12}(\.\d{1,6})?$/;
const MAX_RANGE_DAYS = 731;
const DAY = 86_400_000;

type Ref = { sourceSystem: string; referenceType: string; referenceId: string };
export type AnalyticsRow = { defectCodes: string[]; defectLocation: string | null; sourceType: string; severity: string; quantity: unknown; createdAt: Date };
export type ParetoItem = { key: string; label: string; count: number; quantity: number; percent: number; cumulativePercent: number };

// NCR에 쓰는 코드는 활성 카탈로그에 있어야 한다. 모르는 코드를 모두 알려준다.
export function assertCatalogCodes(requested: { defectCodes?: string[]; defectLocation?: string }, active: { kind: string; code: string }[]) {
  const known = (kind: string) => new Set(active.filter((item) => item.kind === kind).map((item) => item.code));
  const defects = known("DEFECT");
  const unknown = (requested.defectCodes ?? []).filter((code) => !defects.has(code));
  if (requested.defectLocation && !known("LOCATION").has(requested.defectLocation)) unknown.push(requested.defectLocation);
  if (unknown.length) throw new UnprocessableEntityException(`Unknown or inactive defect catalog codes: ${unknown.join(", ")}`);
  if (new Set(requested.defectCodes ?? []).size !== (requested.defectCodes ?? []).length) throw new UnprocessableEntityException("Defect codes must not repeat");
}

// 스캔 목록에서 같은 대상이 두 번 들어오면 NCR이 중복되므로 거부한다.
export function assertBulkReferences(references: Ref[]) {
  if (references.length < 1 || references.length > MAX_BULK_REFERENCES) throw new UnprocessableEntityException(`1 to ${MAX_BULK_REFERENCES} references are required`);
  const seen = new Set<string>();
  for (const ref of references) {
    const key = `${ref.sourceSystem}|${ref.referenceType}|${ref.referenceId}`;
    if (seen.has(key)) throw new UnprocessableEntityException(`Duplicate reference ${ref.sourceSystem}/${ref.referenceType}/${ref.referenceId}`);
    seen.add(key);
  }
}

export function attachmentStorageKey(companyCode: string, ncrId: string, contentSha256: string): string {
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(companyCode) || !/^[0-9a-f-]{36}$/i.test(ncrId) || !/^[0-9a-f]{64}$/.test(contentSha256)) throw new UnprocessableEntityException("Invalid storage key");
  return `${companyCode}/ncr/${ncrId}/${contentSha256}.bin`;
}

// 기본 기간은 최근 90일, 최대 2년. to는 그날 끝까지 포함한다.
export function analyticsRange(from?: string, to?: string, now = new Date()) {
  const end = to ? new Date(new Date(to).getTime() + (to.length === 10 ? DAY - 1 : 0)) : now;
  const start = from ? new Date(from) : new Date(end.getTime() - 90 * DAY);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw new BadRequestException("from and to must be ISO dates");
  if (start > end) throw new BadRequestException("from must not be after to");
  if (end.getTime() - start.getTime() > MAX_RANGE_DAYS * DAY) throw new BadRequestException(`Range must be ${MAX_RANGE_DAYS} days or less`);
  return { start, end };
}

const quantityOf = (value: unknown) => {
  const numeric = Number(value ?? 0);
  return Number.isFinite(numeric) ? numeric : 0;
};

// 불량 코드 기준이면 NCR 하나가 코드 여러 개에 각각 집계된다(Pareto 관례). 코드가 없으면 UNCODED.
export function paretoOf(rows: AnalyticsRow[], groupBy: (typeof PARETO_GROUPS)[number], labels: Record<string, string> = {}): ParetoItem[] {
  const totals = new Map<string, { count: number; quantity: number }>();
  for (const row of rows) {
    const keys = groupBy === "defectCode" ? (row.defectCodes.length ? row.defectCodes : [UNCODED]) : [(groupBy === "defectLocation" ? row.defectLocation : row[groupBy]) ?? UNCODED];
    for (const key of keys) {
      const total = totals.get(key) ?? { count: 0, quantity: 0 };
      total.count += 1;
      total.quantity += quantityOf(row.quantity);
      totals.set(key, total);
    }
  }
  const sum = [...totals.values()].reduce((acc, item) => acc + item.count, 0);
  let running = 0;
  return [...totals.entries()]
    .sort((a, b) => b[1].count - a[1].count || b[1].quantity - a[1].quantity || a[0].localeCompare(b[0]))
    .map(([key, total]) => {
      running += total.count;
      return { key, label: labels[key] ?? (key === UNCODED ? "미분류" : key), count: total.count, quantity: total.quantity, percent: round(total.count / sum), cumulativePercent: round(running / sum) };
    });
}

const round = (ratio: number) => Math.round(ratio * 1000) / 10;

// 회사 표준시(기본 Asia/Seoul) 기준 날짜 키. week는 그 주 월요일 날짜다.
// Intl.DateTimeFormat 생성 비용이 커서 시간대별로 한 번만 만든다(보안 검토 M2).
const dayFormats = new Map<string, Intl.DateTimeFormat>();
function dayKey(date: Date, timeZone: string) {
  let format = dayFormats.get(timeZone);
  if (!format) dayFormats.set(timeZone, (format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })));
  return format.format(date);
}
export function bucketKey(date: Date, bucket: (typeof TREND_BUCKETS)[number], timeZone = "Asia/Seoul") {
  const day = dayKey(date, timeZone);
  if (bucket === "day") return day;
  if (bucket === "month") return day.slice(0, 7);
  const utc = new Date(`${day}T00:00:00Z`);
  const monday = new Date(utc.getTime() - ((utc.getUTCDay() + 6) % 7) * DAY);
  return monday.toISOString().slice(0, 10);
}

// 빈 구간도 0으로 채워 추세선이 끊기지 않게 한다.
export function trendOf(rows: AnalyticsRow[], bucket: (typeof TREND_BUCKETS)[number], start: Date, end: Date, timeZone = "Asia/Seoul") {
  const series = new Map<string, { bucket: string; count: number; quantity: number; bySeverity: Record<string, number> }>();
  for (let cursor = start.getTime(); cursor <= end.getTime(); cursor += DAY) {
    const key = bucketKey(new Date(cursor), bucket, timeZone);
    if (!series.has(key)) series.set(key, { bucket: key, count: 0, quantity: 0, bySeverity: {} });
  }
  const endKey = bucketKey(end, bucket, timeZone);
  if (!series.has(endKey)) series.set(endKey, { bucket: endKey, count: 0, quantity: 0, bySeverity: {} });
  for (const row of rows) {
    const point = series.get(bucketKey(row.createdAt, bucket, timeZone));
    if (!point) continue;
    point.count += 1;
    point.quantity += quantityOf(row.quantity);
    point.bySeverity[row.severity] = (point.bySeverity[row.severity] ?? 0) + 1;
  }
  return [...series.values()].sort((a, b) => a.bucket.localeCompare(b.bucket));
}
