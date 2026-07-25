// Endpoint별 PLM 최소 Platform 역할을 선언한다.
import type { DomainRoleLevel } from "@ax/auth";
import { SetMetadata } from "@nestjs/common";

export const REQUIRED_ROLE_KEY = "plmRequiredRole";
export const RequireRole = (role: DomainRoleLevel) => SetMetadata(REQUIRED_ROLE_KEY, role);
