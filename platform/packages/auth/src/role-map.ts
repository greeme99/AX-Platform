// Keycloak 표준 역할 → 도메인 permissions 매핑 (Configuration over Coding — 도메인이 매핑표를 주입한다). WP2-b 설계결정 2.
import type { AxJwtClaims, AxRole } from "./index.js";

/** 도메인별 역할→권한 매핑표. 예. { "mes:admin": ["*"], "mes:viewer": ["*:read"] } */
export type RolePermissionMap = Record<string, readonly string[]>;

/** 클레임의 역할들을 도메인 권한 문자열 배열로 변환한다 (중복 제거). */
export function mapRolesToPermissions(
  claims: Pick<AxJwtClaims, "roles">,
  map: RolePermissionMap,
): string[] {
  const perms = new Set<string>();
  for (const role of claims.roles) {
    for (const p of map[role] ?? []) perms.add(p);
  }
  return [...perms];
}

/** MES 기본 매핑표 (기존 DEFAULT_ROLES 권한셋 보존 — task-plan-wp2-sso 설계결정 2) */
export const MES_ROLE_PERMISSIONS: RolePermissionMap = {
  "mes:admin": ["*"],
  "mes:supervisor": ["wo:*", "op:*", "machine:*", "quality:*", "pm:*", "ncr:*"],
  "mes:operator": ["wo:read", "op:read", "op:result", "material:*"],
  "mes:viewer": ["*:read"],
  "platform:admin": ["*"],
  "platform:auditor": ["*:read"],
} as const;

/** 역할 → 기존 MES roleCode 근사 매핑 (프론트 useAuth 호환용) */
export function toLegacyRoleCode(roles: AxRole[]): string {
  if (roles.includes("mes:admin") || roles.includes("platform:admin")) return "ADMIN";
  if (roles.includes("mes:supervisor")) return "MANAGER";
  if (roles.includes("mes:operator")) return "OPERATOR";
  return "VIEWER";
}
