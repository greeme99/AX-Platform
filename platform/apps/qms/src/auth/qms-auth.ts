// OIDC Claim을 QMS 회사 경계와 업무 역할 정책에 연결한다.
import { createVerifier, hasRole, hasRoleAtLeast, type AxJwtClaims, type AxRole, type DomainRoleLevel } from "@ax/auth";
import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { loadAppConfig } from "../config/app-config";

const PUBLIC = "qmsPublic";
const BUSINESS_ROLE = "qmsBusinessRole";
export type QmsBusinessRole = "qms:inspector" | "qms:engineer" | "qms:reviewer" | "qms:approver" | "qms:effectiveness-reviewer" | "qms:viewer";
export const Public = () => SetMetadata(PUBLIC, true);
// 여러 역할을 주면 그중 하나만 있으면 된다(예: 현장 검사원과 엔지니어가 함께 쓰는 NCR 증적 첨부).
export const RequireQmsRole = (...roles: [QmsBusinessRole, ...QmsBusinessRole[]]) => SetMetadata(BUSINESS_ROLE, roles satisfies AxRole[]);

export interface AuthenticatedRequest extends Request { claims?: AxJwtClaims; }
export interface ActorContext { actorId: string; companyCode: string; roles: string[]; traceId?: string; name?: string; }
export function actorContext(request: AuthenticatedRequest): ActorContext {
  const trace = request.headers["x-trace-id"];
  return {
    actorId: request.claims?.sub ?? "dual-mode",
    companyCode: request.claims?.companyCode ?? "dual-mode",
    roles: request.claims?.roles ?? [],
    traceId: Array.isArray(trace) ? trace[0] : trace,
    name: request.claims?.preferredUsername,
  };
}

// @ax/auth parseClaims가 azp를 보존하지 않으므로, 서명 검증을 통과한 토큰의 payload에서 직접 읽는다.
export function tokenAzp(token: string): string | undefined {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as { azp?: unknown };
    return typeof payload.azp === "string" ? payload.azp : undefined;
  } catch {
    return undefined;
  }
}

export function assertAllowedAzp(token: string, allowed: string[]) {
  if (allowed.length === 0) return;
  const azp = tokenAzp(token);
  if (!azp || !allowed.includes(azp)) throw new UnauthorizedException("Token client is not allowed");
}

@Injectable()
export class QmsAuthGuard implements CanActivate {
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
    assertAllowedAzp(authorization.slice(7), this.config.oidcAllowedAzp);
    const exact = this.reflector.getAllAndOverride<QmsBusinessRole[]>(BUSINESS_ROLE, [context.getHandler(), context.getClass()]);
    if (exact && !exact.some((role) => hasRole(request.claims!, role))) throw new ForbiddenException(`${exact.join(" or ")} role is required`);
    if (exact) return true;
    const write = ["POST", "PUT", "PATCH", "DELETE"].includes(request.method);
    const minimum: DomainRoleLevel = write ? "operator" : "viewer";
    const businessRead = request.claims.roles.some((role) => role.startsWith("qms:"));
    if (!write && businessRead) return true;
    if (!hasRoleAtLeast(request.claims, "qms", minimum)) throw new ForbiddenException(`qms:${minimum} role or higher is required`);
    return true;
  }
}
