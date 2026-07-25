// OIDC Claim을 CRM 회사 경계와 영업·서비스 업무 역할에 연결한다.
import { createVerifier, hasRole, hasRoleAtLeast, type AxJwtClaims, type AxRole, type DomainRoleLevel } from "@ax/auth";
import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { loadAppConfig } from "../config/app-config";

const PUBLIC = "crmPublic";
const BUSINESS_ROLE = "crmBusinessRole";
export type CrmBusinessRole = "crm:sales-representative" | "crm:sales-manager" | "crm:service-agent" | "crm:service-manager" | "crm:quality-liaison" | "crm:viewer" | "crm:admin";
export const Public = () => SetMetadata(PUBLIC, true);
export const RequireCrmRole = (...roles: CrmBusinessRole[]) => SetMetadata(BUSINESS_ROLE, roles satisfies AxRole[]);

export interface AuthenticatedRequest extends Request { claims?: AxJwtClaims; }
export interface ActorContext { actorId: string; companyCode: string; roles: string[]; traceId?: string; }
export function actorContext(request: AuthenticatedRequest): ActorContext {
  const trace = request.headers["x-trace-id"];
  return {
    actorId: request.claims?.sub ?? "dual-mode",
    companyCode: request.claims?.companyCode ?? "dual-mode",
    roles: request.claims?.roles ?? [],
    traceId: Array.isArray(trace) ? trace[0] : trace,
  };
}

@Injectable()
export class CrmAuthGuard implements CanActivate {
  private readonly config = loadAppConfig();
  private readonly verify = createVerifier({ issuer: this.config.oidcIssuer, audience: this.config.oidcAudience });
  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext) {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, [context.getHandler(), context.getClass()])) return true;
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith("Bearer ")) {
      if (this.config.authMode === "dual") return true;
      throw new UnauthorizedException("Bearer token is required");
    }
    try { request.claims = await this.verify(authorization.slice(7)); }
    catch { throw new UnauthorizedException("Token verification failed"); }
    const exact = this.reflector.getAllAndOverride<CrmBusinessRole[]>(BUSINESS_ROLE, [context.getHandler(), context.getClass()]);
    if (exact?.length && !exact.some((role) => hasRole(request.claims!, role))) throw new ForbiddenException(`${exact.join(" or ")} role is required`);
    if (exact?.length) return true;
    const write = ["POST", "PUT", "PATCH", "DELETE"].includes(request.method);
    const minimum: DomainRoleLevel = write ? "operator" : "viewer";
    const businessRead = request.claims.roles.some((role) => role.startsWith("crm:"));
    if (!write && businessRead) return true;
    if (!hasRoleAtLeast(request.claims, "crm", minimum)) throw new ForbiddenException(`crm:${minimum} role or higher is required`);
    return true;
  }
}
