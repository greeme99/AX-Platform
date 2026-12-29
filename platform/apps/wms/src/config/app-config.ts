// AX-WMS 실행 설정을 한 곳에서 검증해 잘못된 Production 기동을 차단한다.
export type AuthMode = "oidc" | "dual";

export interface AppConfig {
  port: number;
  authMode: AuthMode;
  oidcIssuer: string;
  oidcAudience?: string;
  outboxRelayIntervalMs: number;
  outboxTransport: "log" | "http";
  outboxHttpGoodsIssueUrl?: string;
  outboxHttpEventSecret?: string;
  archiveUrl?: string;
}

function positiveInteger(raw: string | undefined, fallback: number, name: string): number {
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
  return value;
}

export function loadAppConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const authMode = (env.AUTH_MODE ?? "oidc") as AuthMode;
  if (authMode !== "oidc" && authMode !== "dual") throw new Error("AUTH_MODE must be oidc or dual");
  if (env.NODE_ENV === "production" && authMode === "dual") {
    throw new Error("AUTH_MODE=dual is forbidden in production");
  }
  const outboxTransport = (env.OUTBOX_TRANSPORT ?? "log") as "log" | "http";
  if (outboxTransport !== "log" && outboxTransport !== "http") throw new Error("OUTBOX_TRANSPORT must be log or http");
  if (outboxTransport === "http" && !env.OUTBOX_HTTP_GOODS_ISSUE_URL) throw new Error("OUTBOX_HTTP_GOODS_ISSUE_URL is required for HTTP transport");
  if (env.NODE_ENV === "production" && outboxTransport === "http") throw new Error("Dev HTTP Outbox transport is forbidden in production");
  if (env.NODE_ENV === "production" && !env.ARCHIVE_URL) throw new Error("ARCHIVE_URL is required in production");

  const oidcIssuer = env.OIDC_ISSUER ?? "http://localhost:8081/realms/ax-enterprise";
  if (authMode === "oidc" && !oidcIssuer) throw new Error("OIDC_ISSUER is required in oidc mode");

  return {
    port: positiveInteger(env.PORT, 4016, "PORT"),
    authMode,
    oidcIssuer,
    oidcAudience: env.OIDC_AUDIENCE,
    outboxRelayIntervalMs: positiveInteger(env.OUTBOX_RELAY_INTERVAL_MS, 2000, "OUTBOX_RELAY_INTERVAL_MS"),
    outboxTransport,
    outboxHttpGoodsIssueUrl: env.OUTBOX_HTTP_GOODS_ISSUE_URL,
    outboxHttpEventSecret: env.OUTBOX_HTTP_EVENT_SECRET,
    archiveUrl: env.ARCHIVE_URL,
  };
}
