// AX-CRM 인증·Shadow 통합·AI Mock 실행 설정을 검증한다.
export type AuthMode = "oidc" | "dual";
export type OutboxTransport = "log" | "shadow";
export type AiMode = "disabled" | "mock";

export function loadAppConfig(env: NodeJS.ProcessEnv = process.env) {
  const authMode = (env.AUTH_MODE ?? "oidc") as AuthMode;
  const outboxTransport = (env.OUTBOX_TRANSPORT ?? "shadow") as OutboxTransport;
  const aiMode = (env.AI_MODE ?? "mock") as AiMode;
  if (!("oidc dual".split(" ") as string[]).includes(authMode)) throw new Error("AUTH_MODE must be oidc or dual");
  if (!("log shadow".split(" ") as string[]).includes(outboxTransport)) throw new Error("OUTBOX_TRANSPORT must be log or shadow before broker approval");
  if (!("disabled mock".split(" ") as string[]).includes(aiMode)) throw new Error("AI_MODE must be disabled or mock before AI Platform approval");
  if (env.NODE_ENV === "production" && authMode === "dual") throw new Error("AUTH_MODE=dual is forbidden in production");
  if (env.NODE_ENV === "production" && !env.ARCHIVE_URL) throw new Error("ARCHIVE_URL is required in production");
  const positive = (raw: string | undefined, fallback: number, name: string) => {
    const value = raw === undefined ? fallback : Number(raw);
    if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
    return value;
  };
  return {
    port: positive(env.PORT, 4060, "PORT"),
    authMode,
    oidcIssuer: env.OIDC_ISSUER ?? "http://localhost:8081/realms/ax-enterprise",
    oidcAudience: env.OIDC_AUDIENCE,
    outboxTransport,
    aiMode,
    archiveUrl: env.ARCHIVE_URL,
    outboxRelayIntervalMs: positive(env.OUTBOX_RELAY_INTERVAL_MS, 2000, "OUTBOX_RELAY_INTERVAL_MS"),
  };
}
