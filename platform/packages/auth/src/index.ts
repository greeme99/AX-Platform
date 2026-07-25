// OIDC SSO·JWT 검증·RBAC 공통 인증 패키지 진입점 (ADR-006, 08_IAM_SSO_설계서 §6). 도메인 서비스의 자체 인증을 금지한다.
export const AUTH_PACKAGE_VERSION = "0.2.0";

export { createVerifier, parseClaims, AxTokenError, type VerifierConfig } from "./verify.js";
export {
  mapRolesToPermissions,
  toLegacyRoleCode,
  MES_ROLE_PERMISSIONS,
  type RolePermissionMap,
} from "./role-map.js";

// ---------- 토큰 클레임 (08 문서 §3) ----------

/** 데이터 민감도 등급. 0 공개 / 1 내부 / 2 민감 / 3 기밀 (08 문서 §5) */
export type SensitivityLevel = 0 | 1 | 2 | 3;

/** 역할 형식 `{domain}:{role}` — 예. "mes:supervisor", "platform:admin" */
export type AxRole = `${string}:${string}`;

export interface AxJwtClaims {
  sub: string;
  preferredUsername: string;
  name?: string;
  companyCode: string;
  plantCodes: string[];
  roles: AxRole[];
  sensitivityClearance: SensitivityLevel;
  aud: string[];
  iss: string;
  exp: number;
}

// ---------- 표준 도메인 역할 패턴 (08 문서 §4.2) ----------

export const DOMAIN_ROLE_LEVELS = ["viewer", "operator", "supervisor", "admin"] as const;
export type DomainRoleLevel = (typeof DOMAIN_ROLE_LEVELS)[number];

export function makeRole(domain: string, level: DomainRoleLevel): AxRole {
  return `${domain}:${level}`;
}

// ---------- 인가 검사 (08 문서 §6) ----------

export function hasRole(claims: AxJwtClaims, role: AxRole): boolean {
  return claims.roles.includes(role) || claims.roles.includes("platform:admin");
}

/** 도메인 역할의 상하관계 검사 — supervisor는 operator·viewer 권한을 포함한다. */
export function hasRoleAtLeast(
  claims: AxJwtClaims,
  domain: string,
  minLevel: DomainRoleLevel,
): boolean {
  const minIdx = DOMAIN_ROLE_LEVELS.indexOf(minLevel);
  return DOMAIN_ROLE_LEVELS.some(
    (level, idx) => idx >= minIdx && hasRole(claims, makeRole(domain, level)),
  );
}

export interface AccessRequirement {
  sensitivity?: SensitivityLevel;
  role?: AxRole;
  plantCode?: string;
}

export function canAccess(claims: AxJwtClaims, req: AccessRequirement): boolean {
  if (req.sensitivity !== undefined && claims.sensitivityClearance < req.sensitivity) return false;
  if (req.role !== undefined && !hasRole(claims, req.role)) return false;
  if (req.plantCode !== undefined && !claims.plantCodes.includes(req.plantCode)) return false;
  return true;
}

// ---------- 감사 이벤트 (08 문서 §7) ----------

export const IAM_AUDIT_EVENT_TYPE = "com.ax.iam.audit.recorded.v1" as const;

export interface IamAuditPayload {
  action:
    | "LOGIN"
    | "LOGOUT"
    | "LOGIN_FAILED"
    | "ACCESS_DENIED"
    | "SENSITIVE_ACCESS"
    | "ROLE_CHANGED"
    | "MASTER_STATUS_CHANGED";
  sub: string;
  clientId: string;
  resource?: string;
  sensitivity?: SensitivityLevel;
  detail?: Record<string, string>;
  occurredAt: string; // RFC3339
}
