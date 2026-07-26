// AX-QMS 실행 설정과 승인 전 브로커 경계를 검증한다.
export type AuthMode = "oidc" | "dual";

export function loadAppConfig(env: NodeJS.ProcessEnv = process.env) {
  const authMode = (env.AUTH_MODE ?? "oidc") as AuthMode;
  if (!(["oidc", "dual"] as string[]).includes(authMode)) throw new Error("AUTH_MODE must be oidc or dual");
  if (env.NODE_ENV === "production" && authMode === "dual") throw new Error("AUTH_MODE=dual is forbidden in production");
  if ((env.OUTBOX_TRANSPORT ?? "log") !== "log") throw new Error("Only the log Outbox transport is available before Platform Team broker approval");
  if (env.NODE_ENV === "production" && !env.ARCHIVE_URL) throw new Error("ARCHIVE_URL is required in production");
  const positive = (raw: string | undefined, fallback: number, name: string) => {
    const value = raw === undefined ? fallback : Number(raw);
    if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
    return value;
  };
  return {
    port: positive(env.PORT, 4040, "PORT"),
    authMode,
    oidcIssuer: env.OIDC_ISSUER ?? "http://localhost:8081/realms/ax-enterprise",
    oidcAudience: env.OIDC_AUDIENCE,
    archiveUrl: env.ARCHIVE_URL,
    outboxRelayIntervalMs: positive(env.OUTBOX_RELAY_INTERVAL_MS, 2000, "OUTBOX_RELAY_INTERVAL_MS"),
  };
}
