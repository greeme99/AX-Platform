// PLM 업무 Endpoint에 필요한 정확 역할을 선언한다.
import type { AxRole } from "@ax/auth";
import { SetMetadata } from "@nestjs/common";

export type PlmBusinessRole = "plm:engineer" | "plm:reviewer" | "plm:approver";
export const REQUIRED_BUSINESS_ROLE_KEY = "plmRequiredBusinessRole";
export const RequireBusinessRole = (...roles: [PlmBusinessRole, ...PlmBusinessRole[]]) =>
  SetMetadata(REQUIRED_BUSINESS_ROLE_KEY, roles satisfies AxRole[]);
