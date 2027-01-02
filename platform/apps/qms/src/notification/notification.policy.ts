// 알림 메시지·백오프·요약 키·오류 정제를 순수 함수로 둔다(P10, DEC-QMS-WEB-036).
// 메시지는 최소 정보(사건 종류·기록 ID·상태·화면 링크)만 담는다. 설명·사람 ID는 payload에 있어도 읽지 않는다.
// ponytail: 기록 번호 체계가 없는 NCR·CAPA는 UUID를 그대로 쓴다. 번호 체계가 생기면 buildMessage의 ref만 바꾼다.

export const CHANNELS = ["SLACK", "TELEGRAM"] as const;
export type Channel = (typeof CHANNELS)[number];
export const STATUSES = ["PENDING", "SENT", "FAILED", "SKIPPED"] as const; // SKIPPED: 채널 첫 기동 전 이벤트(DEC-040)
// 채널에 outbox 발송 기록이 없으면(첫 기동) 프로세스 기동 전 이벤트는 보내지 않는다.
export const initialStatus = (freshChannel: boolean, createdAt: Date, bootAt: Date) => (freshChannel && createdAt < bootAt ? "SKIPPED" : "PENDING");
export const DEFAULT_EVENTS = [
  "com.ax.qms.nonconformance.raised.v1",
  "com.ax.qms.disposition.decided.v1",
  "com.ax.qms.inspection.completed.v1",
  "com.ax.qms.inspection-specification.activated.v1",
  "com.ax.qms.capa.completed.v1",
  "com.ax.qms.complaint.reopened.v1",
  "com.ax.qms.maintenance-breakdown.reported.v1",
  "com.ax.qms.pfmea-action.created.v1",
  "com.ax.qms.internal-audit.closed.v1",
] as const;
// DEC-036: 첫 시도 + 재시도 5회(1·2·4·8·16분) = 총 6회 실패 시 FAILED.
export const MAX_ATTEMPTS = 6;
// 실패 n회째 뒤 대기 분(1·2·4·8·16). 5회째 실패는 대기 없이 FAILED로 확정한다.
const BACKOFF_MINUTES = [1, 2, 4, 8, 16];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 이벤트 → [한글 라벨, 기록 ID 필드, 화면 경로, 기본 상태]
const EVENTS: Record<string, { label: string; idField: string; path: string; status: string }> = {
  "com.ax.qms.nonconformance.raised.v1": { label: "부적합 발행", idField: "nonconformanceId", path: "nonconformances", status: "발행" },
  "com.ax.qms.disposition.decided.v1": { label: "부적합 처분 결정", idField: "nonconformanceId", path: "nonconformances", status: "처분 결정" },
  "com.ax.qms.inspection.completed.v1": { label: "검사 완료", idField: "inspectionLotId", path: "inspection-lots", status: "완료" },
  "com.ax.qms.inspection-specification.activated.v1": { label: "검사기준 활성화", idField: "specificationId", path: "specifications", status: "활성" },
  "com.ax.qms.capa.completed.v1": { label: "CAPA 완료", idField: "capaId", path: "capas", status: "완료" },
  "com.ax.qms.complaint.reopened.v1": { label: "고객 불만 재오픈", idField: "complaintId", path: "complaints", status: "재오픈" },
  // DEC-QMS-WEB-056-3. 신규 이벤트(옵트인: 구독을 켠 회사만 받는다).
  "com.ax.qms.maintenance-breakdown.reported.v1": { label: "설비 고장 접수", idField: "breakdownId", path: "maintenance/breakdowns", status: "접수" },
  "com.ax.qms.pfmea-action.created.v1": { label: "PFMEA 개선 조치 등록", idField: "pfmeaActionId", path: "pfmea-actions", status: "열림" },
  "com.ax.qms.internal-audit.closed.v1": { label: "내부감사 종결", idField: "auditPlanId", path: "audit-plans", status: "종결" },
};
// DEC-QMS-WEB-056-1. 구독 가능한 이벤트(알림 메시지가 있는 이벤트 + 일일 요약).
export const ESCALATION_EVENT = "escalation.overdue";
// 협력사 인증서 만료 알림(릴레이 스캔, 옵트인). 임박(30일 이내)·만료 단계별 1회.
export const CERT_EXPIRY_EVENT = "supplier.certificate.expiry";
// 정기 KPI 리포트 발행 알림(DEC-QMS-WEB-057-4, 옵트인).
export const KPI_REPORT_EVENT = "kpi.report.published";
export const CERT_SOON_DAYS = 30;
// 구독 행이 없는 회사에도 기본 전송하는 이벤트는 기존 6종뿐이고, 신규 3종은 명시 구독이 있어야 받는다.
export const OPT_IN_EVENTS = new Set([
  "com.ax.qms.maintenance-breakdown.reported.v1",
  "com.ax.qms.pfmea-action.created.v1",
  "com.ax.qms.internal-audit.closed.v1",
  KPI_REPORT_EVENT,
]);
export const SUBSCRIBABLE_EVENTS = [...Object.keys(EVENTS), "digest.daily", ESCALATION_EVENT, CERT_EXPIRY_EVENT, KPI_REPORT_EVENT];
export const MAX_SUBSCRIPTION_ITEMS = 50;
// 구독 행이 없으면 기존 방식(모두 허용). 있으면 그 이벤트×채널에 활성 구독이 하나라도 있어야 보낸다.
export const subscriptionAllows = (rows: { eventType: string; channel: string; enabled: boolean }[], eventType: string, channel: string) =>
  (rows.length === 0 && !OPT_IN_EVENTS.has(eventType)) || rows.some((r) => r.enabled && r.eventType === eventType && r.channel === channel);
// 판정 값은 허용 목록만 노출한다(자유 텍스트 유입 방지).
const DECISIONS = new Set(["PASS", "FAIL", "CONDITIONAL", "PENDING"]);

export const baseUrl = (env: NodeJS.ProcessEnv = process.env) => (env.QMS_WEB_BASE_URL?.trim() || "http://localhost:3004").replace(/\/+$/, "");

export function buildMessage(type: string, data: unknown, base: string): { text: string; recordRef: string | null } | null {
  const meta = EVENTS[type];
  if (!meta) return null;
  const d = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const raw = d[meta.idField];
  const ref = typeof raw === "string" && UUID.test(raw) ? raw : null;
  const decision = typeof d.decision === "string" && DECISIONS.has(d.decision) ? d.decision : undefined;
  const status = decision ? `${meta.status}(${decision})` : meta.status;
  const link = ref ? `${base}/${meta.path}/${ref}` : `${base}/${meta.path}`;
  return { text: `[AX-QMS] ${meta.label} | 기록: ${ref ?? "-"} | 상태: ${status} | ${link}`, recordRef: ref };
}

export interface DigestCounts { actionOverdue: number; capaActionOverdue: number; calibrationSoon: number; calibrationExpired: number; reliabilityOverdue: number; trainingIssues: number }
export const digestKey = (date: string, company: string) => `digest:${date}:${company}`;
// 모두 0건이면 null(발송 생략).
export function buildDigest(c: DigestCounts, base: string): string | null {
  if (c.actionOverdue + c.capaActionOverdue + c.calibrationSoon + c.calibrationExpired + c.reliabilityOverdue + c.trainingIssues === 0) return null;
  return `[AX-QMS] 일일 요약 | 조치 기한 초과 ${c.actionOverdue}건 | CAPA 조치 기한 초과 ${c.capaActionOverdue}건 | 교정 만료 7일 이내 ${c.calibrationSoon}건 | 교정 만료 초과 ${c.calibrationExpired}건 | 신뢰성 시험 초과 ${c.reliabilityOverdue}건 | ${c.trainingIssues > 0 ? `교육 만료·재교육 ${c.trainingIssues}건 | ` : ""}${base}`;
}

// 실패 횟수(attempts, 이번 실패 포함)에 대한 다음 시도 지연(ms). null이면 FAILED 확정.
export function nextDelayMs(attempts: number, baseMs = 60_000): number | null {
  if (attempts >= MAX_ATTEMPTS) return null;
  return BACKOFF_MINUTES[Math.max(0, attempts - 1)] * baseMs;
}

// URL·봇 토큰·알려진 비밀값을 지우고 200자로 자른다.
export function sanitizeError(error: unknown, secrets: (string | undefined)[] = []): string {
  let text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  for (const s of secrets) if (s) text = text.split(s).join("[redacted]");
  text = text.replace(/https?:\/\/\S+/gi, "[url]").replace(/bot\d+:[A-Za-z0-9_-]+/g, "bot[redacted]");
  return text.slice(0, 200);
}

// DEC-QMS-WEB-056-2. 에스컬레이션: 열린 조치가 기한을 넘긴 일수가 단계 임계(기본 1·7·14일)에 닿을 때마다 그 단계 알림을 한 번만 보낸다.
// 발송 기록 키(escalation:<종류>:<ID>:L<단계>)×채널 유니크라 폴링을 반복해도 중복되지 않고, 단계가 오르면 새 알림이 나간다. 구독(escalation.overdue)을 켠 회사만 대상(옵트인).
export const ESCALATION_DEFAULT_DAYS = [1, 7, 14];
export type EscalationKind = "CAPA_ACTION" | "QUALITY_ACTION";
// 쉼표 목록(오름차순 양의 정수, 최대 5개, 중복 불가)만 받고 잘못되면 기본값.
export function parseEscalationDays(raw: string | undefined): number[] {
  if (!raw?.trim()) return [...ESCALATION_DEFAULT_DAYS];
  const days = raw.split(",").map((v) => Number(v.trim()));
  const valid = days.length <= 5 && days.every((d, i) => Number.isInteger(d) && d >= 1 && d <= 365 && (i === 0 || d > days[i - 1]));
  return valid ? days : [...ESCALATION_DEFAULT_DAYS];
}
// 기한 초과 일수 이하인 임계의 개수 = 단계(0이면 대상 아님).
export const escalationLevel = (daysOverdue: number, days: number[]) => days.filter((d) => daysOverdue >= d).length;
export const escalationKey = (kind: EscalationKind, id: string, level: number) => `escalation:${kind}:${id}:L${level}`;
export function buildEscalation(kind: EscalationKind, level: number, daysOverdue: number, ids: { id: string; capaId?: string }, base: string): string {
  const label = kind === "CAPA_ACTION" ? "CAPA 조치" : "품질 조치";
  const link = kind === "CAPA_ACTION" && ids.capaId ? `${base}/capas/${ids.capaId}` : `${base}/actions/${ids.id}`;
  return `[AX-QMS] 에스컬레이션 ${level}단계 | ${label} 기한 ${daysOverdue}일 초과 | 기록: ${ids.id} | ${link}`;
}
// DEC-QMS-WEB-056-3. 협력사 인증서: 만료일이 오늘 이전이면 EXPIRED, 30일 이내면 SOON, 아니면 null(대상 아님).
export type CertState = "SOON" | "EXPIRED";
export function certState(expiresOn: Date, today: Date): CertState | null {
  const days = Math.floor((expiresOn.getTime() - today.getTime()) / 86_400_000);
  return days < 0 ? "EXPIRED" : days <= CERT_SOON_DAYS ? "SOON" : null;
}
export const certKey = (certId: string, state: CertState) => `certexp:${certId}:${state}`;
export function buildCertExpiry(state: CertState, c: { id: string; supplierId: string; standard: string; expiresOn: Date }, base: string): string {
  const date = c.expiresOn.toISOString().slice(0, 10);
  return `[AX-QMS] 협력사 인증서 ${state === "EXPIRED" ? "만료" : "만료 임박"} | ${c.standard} 만료일 ${date} | 기록: ${c.id} | ${base}/suppliers/${c.supplierId}`;
}
export const kpiReportKey = (runId: string) => `kpireport:${runId}`;
export const buildKpiReport = (name: string, from: string, to: string, reportId: string, runId: string, base: string) =>
  `[AX-QMS] KPI 리포트 발행 | ${name} | 기간 ${from}~${to} | 실행: ${runId} | ${base}/kpi/reports/${reportId}`;
