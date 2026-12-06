// AX-PLM 실행 설정을 한 곳에서 검증해 잘못된 Production 기동을 차단한다.
export type AuthMode = "oidc" | "dual";

export interface AppConfig {
  port: number;
  authMode: AuthMode;
  oidcIssuer: string;
  oidcAudience?: string;
  outboxRelayIntervalMs: number;
  outboxTransport: "log" | "http" | "redis";
  redisUrl?: string;
  redisStreamKey: string;
  outboxHttpRevisionReleasedUrl?: string;
  outboxHttpQmsRevisionReleasedUrl?: string;
  outboxHttpMdmItemProjectionUrl?: string;
  mdmRelayTokenUrl?: string;
  mdmRelayClientId?: string;
  mdmRelayClientSecret?: string;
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
  const outboxTransport = (env.OUTBOX_TRANSPORT ?? "log") as "log" | "http" | "redis";
  if (outboxTransport !== "log" && outboxTransport !== "http" && outboxTransport !== "redis") {
    throw new Error("OUTBOX_TRANSPORT must be log, http or redis");
  }
  if (outboxTransport === "http" && !env.OUTBOX_HTTP_REVISION_RELEASED_URL) {
    throw new Error("OUTBOX_HTTP_REVISION_RELEASED_URL is required for HTTP transport");
  }
  if (outboxTransport === "redis" && !env.REDIS_URL) {
    throw new Error("REDIS_URL is required for Redis Streams transport");
  }
  const mdmRelay = {
    url: env.OUTBOX_HTTP_MDM_ITEM_PROJECTION_URL,
    tokenUrl: env.MDM_RELAY_TOKEN_URL,
    clientId: env.MDM_RELAY_CLIENT_ID,
    clientSecret: env.MDM_RELAY_CLIENT_SECRET,
  };
  if (env.NODE_ENV === "production" && Object.values(mdmRelay).some((value) => !value)) {
    throw new Error("MDM relay configuration is required in production");
  }
  if (env.NODE_ENV === "production" && !env.ARCHIVE_URL) {
    throw new Error("ARCHIVE_URL is required in production");
  }

  const oidcIssuer = env.OIDC_ISSUER ?? "http://localhost:8081/realms/ax-enterprise";
  if (authMode === "oidc" && !oidcIssuer) throw new Error("OIDC_ISSUER is required in oidc mode");

  return {
    port: positiveInteger(env.PORT, 4040, "PORT"),
    authMode,
    oidcIssuer,
    oidcAudience: env.OIDC_AUDIENCE,
    outboxRelayIntervalMs: positiveInteger(env.OUTBOX_RELAY_INTERVAL_MS, 2000, "OUTBOX_RELAY_INTERVAL_MS"),
    outboxTransport,
    redisUrl: env.REDIS_URL,
    redisStreamKey: env.REDIS_STREAM_KEY ?? "ax:events:plm",
    outboxHttpRevisionReleasedUrl: env.OUTBOX_HTTP_REVISION_RELEASED_URL,
    outboxHttpQmsRevisionReleasedUrl: env.OUTBOX_HTTP_QMS_REVISION_RELEASED_URL,
    outboxHttpMdmItemProjectionUrl: mdmRelay.url,
    mdmRelayTokenUrl: mdmRelay.tokenUrl,
    mdmRelayClientId: mdmRelay.clientId,
    mdmRelayClientSecret: mdmRelay.clientSecret,
    archiveUrl: env.ARCHIVE_URL,
  };
}
