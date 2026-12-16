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
};
// DEC-QMS-WEB-056-1. 구독 가능한 이벤트(알림 메시지가 있는 이벤트 + 일일 요약).
export const SUBSCRIBABLE_EVENTS = [...Object.keys(EVENTS), "digest.daily"];
export const MAX_SUBSCRIPTION_ITEMS = 50;
// 구독 행이 없으면 기존 방식(모두 허용). 있으면 그 이벤트×채널에 활성 구독이 하나라도 있어야 보낸다.
export const subscriptionAllows = (rows: { eventType: string; channel: string; enabled: boolean }[], eventType: string, channel: string) =>
  rows.length === 0 || rows.some((r) => r.enabled && r.eventType === eventType && r.channel === channel);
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
