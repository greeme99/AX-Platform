// Endpoint별 WMS 최소 역할을 선언한다.
import type { DomainRoleLevel } from "@ax/auth";
import { SetMetadata } from "@nestjs/common";

export const REQUIRED_ROLE_KEY = "wmsRequiredRole";
export const RequireRole = (role: DomainRoleLevel) => SetMetadata(REQUIRED_ROLE_KEY, role);
