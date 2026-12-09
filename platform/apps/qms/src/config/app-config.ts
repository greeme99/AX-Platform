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
  const oidcAllowedAzp = (env.OIDC_ALLOWED_AZP ?? "").split(",").map((value) => value.trim()).filter(Boolean);
  if (env.NODE_ENV === "production" && authMode === "oidc" && oidcAllowedAzp.length === 0) throw new Error("OIDC_ALLOWED_AZP is required in production");
  // 포털 realm: 허용 클라이언트는 비어 있으면 기본값(검사 생략 금지), 발급기관은 내부 realm과 달라야 하며, 운영에서는 audience가 필수.
  const portalIssuer = env.OIDC_PORTAL_ISSUER || undefined;
  const portalAzp = (env.OIDC_PORTAL_ALLOWED_AZP ?? "").split(",").map((value) => value.trim()).filter(Boolean);
  if (portalIssuer && portalIssuer === (env.OIDC_ISSUER ?? "http://localhost:8081/realms/ax-enterprise")) throw new Error("OIDC_PORTAL_ISSUER must differ from OIDC_ISSUER");
  if (portalIssuer && env.NODE_ENV === "production" && !env.OIDC_PORTAL_AUDIENCE) throw new Error("OIDC_PORTAL_AUDIENCE is required in production when OIDC_PORTAL_ISSUER is set");
  // 통제문서 원본은 컨테이너 기본 경로에 두면 유실되므로 운영에서는 영속 볼륨 경로를 명시해야 한다.
  if (env.NODE_ENV === "production" && !env.DOCUMENT_STORAGE_DIR) throw new Error("DOCUMENT_STORAGE_DIR is required in production");
  return {
    port: positive(env.PORT, 4070, "PORT"),
    authMode,
    oidcIssuer: env.OIDC_ISSUER ?? "http://localhost:8081/realms/ax-enterprise",
    oidcAudience: env.OIDC_AUDIENCE,
    oidcAllowedAzp,
    // 외부 포털(협력사·고객)은 별도 realm. 발급기관을 정하지 않으면 포털 API는 꺼진다(503).
    oidcPortalIssuer: portalIssuer,
    oidcPortalAudience: env.OIDC_PORTAL_AUDIENCE,
    oidcPortalAllowedAzp: portalAzp.length > 0 ? portalAzp : ["ax-qms-portal"],
    documentStorageDir: env.DOCUMENT_STORAGE_DIR ?? "data/documents",
    documentMaxBytes: positive(env.DOCUMENT_MAX_BYTES, 20 * 1024 * 1024, "DOCUMENT_MAX_BYTES"),
    archiveUrl: env.ARCHIVE_URL,
    outboxRelayIntervalMs: positive(env.OUTBOX_RELAY_INTERVAL_MS, 2000, "OUTBOX_RELAY_INTERVAL_MS"),
  };
}
