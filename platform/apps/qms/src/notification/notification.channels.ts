// 알림 채널 설정(env)과 Slack·Telegram 전송을 담당한다(P10, DEC-QMS-WEB-036). 비밀값은 로그·DB·응답에 남기지 않는다.
import { type Channel, DEFAULT_EVENTS, parseEscalationDays } from "./notification.policy";

const int = (raw: string | undefined, fallback: number, min: number, max: number) => {
  const value = raw === undefined || raw.trim() === "" ? fallback : Number(raw);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
};

export function loadNotifyConfig(env: NodeJS.ProcessEnv = process.env) {
  const events = env.NOTIFY_EVENTS?.split(",").map((s) => s.trim()).filter(Boolean);
  return {
    slackUrl: env.NOTIFY_SLACK_WEBHOOK_URL?.trim() || undefined,
    telegramToken: env.NOTIFY_TELEGRAM_BOT_TOKEN?.trim() || undefined,
    telegramChatId: env.NOTIFY_TELEGRAM_CHAT_ID?.trim() || undefined,
    telegramBase: (env.NOTIFY_TELEGRAM_API_BASE?.trim() || "https://api.telegram.org").replace(/\/+$/, ""),
    events: events?.length ? events : [...DEFAULT_EVENTS],
    pollMs: int(env.NOTIFY_POLL_MS, 30_000, 100, 3_600_000),
    digestHour: int(env.NOTIFY_DIGEST_HOUR, 8, 0, 23),
    escalationDays: parseEscalationDays(env.NOTIFY_ESCALATION_DAYS),
    backoffBaseMs: int(env.NOTIFY_BACKOFF_BASE_MS, 60_000, 1, 3_600_000),
  };
}
export type NotifyConfig = ReturnType<typeof loadNotifyConfig>;

export const enabledChannels = (c: NotifyConfig): Channel[] => [
  ...(c.slackUrl ? (["SLACK"] as const) : []),
  ...(c.telegramToken && c.telegramChatId ? (["TELEGRAM"] as const) : []),
];

// 실패는 오류로 던진다. 메시지에 URL·토큰이 섞이지 않도록 HTTP 상태만 적는다.
export async function sendChannel(c: NotifyConfig, channel: Channel, text: string): Promise<void> {
  const post = (url: string, body: object) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  const response = channel === "SLACK"
    ? await post(c.slackUrl!, { text })
    : await post(`${c.telegramBase}/bot${c.telegramToken}/sendMessage`, { chat_id: c.telegramChatId, text });
  if (!response.ok) throw new Error(`${channel} returned HTTP ${response.status}`);
  // Telegram은 HTTP 200에 ok:false로 거절할 수 있다.
  if (channel === "TELEGRAM" && (await response.json().catch(() => null))?.ok === false) throw new Error("TELEGRAM returned ok=false");
}
