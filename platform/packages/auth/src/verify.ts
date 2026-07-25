// Keycloak JWKS 기반 JWT 검증과 AxJwtClaims 파싱 (08 문서 §3, WP2-b 1단계). 도메인 서비스 Guard가 이 함수를 감싼다.
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import type { AxJwtClaims, AxRole, SensitivityLevel } from "./index.js";

export interface VerifierConfig {
  /** 예. http://localhost:8081/realms/ax-enterprise */
  issuer: string;
  /** 검증 대상 audience. 미지정 시 aud 검증 생략(dev) */
  audience?: string;
}

export class AxTokenError extends Error {
  constructor(
    public readonly code: "EXPIRED" | "INVALID_SIGNATURE" | "INVALID_CLAIMS" | "VERIFY_FAILED",
    message: string,
  ) {
    super(message);
    this.name = "AxTokenError";
  }
}

/** Keycloak realm payload를 AxJwtClaims로 정규화한다. 필수 클레임 누락 시 INVALID_CLAIMS. */
export function parseClaims(payload: JWTPayload): AxJwtClaims {
  const companyCode = payload["company_code"];
  const roles = payload["roles"];
  if (typeof payload.sub !== "string" || typeof companyCode !== "string") {
    throw new AxTokenError("INVALID_CLAIMS", "sub 또는 company_code 클레임 누락");
  }
  const clearanceRaw = Number(payload["sensitivity_clearance"] ?? 0);
  const clearance = ([0, 1, 2, 3] as const).includes(clearanceRaw as SensitivityLevel)
    ? (clearanceRaw as SensitivityLevel)
    : 0;

  return {
    sub: payload.sub,
    preferredUsername: String(payload["preferred_username"] ?? payload.sub),
    name: typeof payload["name"] === "string" ? payload["name"] : undefined,
    companyCode,
    plantCodes: Array.isArray(payload["plant_codes"])
      ? (payload["plant_codes"] as string[])
      : [],
    roles: Array.isArray(roles) ? (roles.filter((r) => typeof r === "string" && r.includes(":")) as AxRole[]) : [],
    sensitivityClearance: clearance,
    aud: Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [],
    iss: String(payload.iss ?? ""),
    exp: Number(payload.exp ?? 0),
  };
}

/** JWKS 원격 셋 캐시 팩토리. 프로세스당 1회 생성해 재사용한다. */
export function createVerifier(config: VerifierConfig) {
  const jwks = createRemoteJWKSet(new URL(`${config.issuer}/protocol/openid-connect/certs`));

  return async function verifyAxJwt(token: string): Promise<AxJwtClaims> {
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: config.issuer,
        audience: config.audience,
      });
      return parseClaims(payload);
    } catch (err) {
      if (err instanceof AxTokenError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('"exp"')) throw new AxTokenError("EXPIRED", "토큰 만료");
      if (msg.toLowerCase().includes("signature")) throw new AxTokenError("INVALID_SIGNATURE", "서명 검증 실패");
      throw new AxTokenError("VERIFY_FAILED", msg);
    }
  };
}
