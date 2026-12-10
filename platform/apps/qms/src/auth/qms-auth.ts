// OIDC Claim을 QMS 회사 경계와 업무 역할 정책에 연결한다.
import { createVerifier, hasRole, hasRoleAtLeast, type AxJwtClaims, type AxRole, type DomainRoleLevel } from "@ax/auth";
import { CanActivate, ExecutionContext, ForbiddenException, Injectable, ServiceUnavailableException, SetMetadata, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { loadAppConfig } from "../config/app-config";

const PUBLIC = "qmsPublic";
const BUSINESS_ROLE = "qmsBusinessRole";
const PORTAL = "qmsPortal";
const PARTNER_CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export type QmsBusinessRole = "qms:inspector" | "qms:engineer" | "qms:reviewer" | "qms:approver" | "qms:effectiveness-reviewer" | "qms:viewer";
export const Public = () => SetMetadata(PUBLIC, true);
// 여러 역할을 주면 그중 하나만 있으면 된다(예: 현장 검사원과 엔지니어가 함께 쓰는 NCR 증적 첨부).
export const RequireQmsRole = (...roles: [QmsBusinessRole, ...QmsBusinessRole[]]) => SetMetadata(BUSINESS_ROLE, roles satisfies AxRole[]);

// 외부 포털 토큰의 신원. 협력사·고객 코드는 토큰 클레임에서만 얻고 요청 값은 믿지 않는다(DEC-QMS-WEB-049).
export interface PortalIdentity { actorId: string; companyCode: string; name?: string; supplierCode?: string; customerCode?: string; }
export interface AuthenticatedRequest extends Request { claims?: AxJwtClaims; portal?: PortalIdentity; }
// 포털 전용 라우트 표시: 내부 realm 토큰은 받지 않고, 내부 라우트는 포털 토큰을 받지 않는다.
export const PortalOnly = () => SetMetadata(PORTAL, true);
export function portalIdentity(request: AuthenticatedRequest): PortalIdentity {
  if (!request.portal) throw new ForbiddenException("Portal token is required");
  return request.portal;
}
export function portalSupplier(request: AuthenticatedRequest) {
  const p = portalIdentity(request);
  if (!p.supplierCode) throw new ForbiddenException("supplier_code claim is required");
  return { companyCode: p.companyCode, supplierCode: p.supplierCode, actorId: p.actorId, name: p.name };
}

export function portalCustomer(request: AuthenticatedRequest) {
  const p = portalIdentity(request);
  if (!p.customerCode) throw new ForbiddenException("customer_code claim is required");
  return { companyCode: p.companyCode, customerCode: p.customerCode, actorId: p.actorId, name: p.name };
}

function tokenPartnerCode(token: string, claim: "supplier_code" | "customer_code"): string | undefined {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
    const value = payload[claim];
    return typeof value === "string" && PARTNER_CODE.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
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
  private readonly verifyPortal = this.config.oidcPortalIssuer ? createVerifier({ issuer: this.config.oidcPortalIssuer, audience: this.config.oidcPortalAudience }) : undefined;
  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext) {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, [context.getHandler(), context.getClass()])) return true;
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authorization = request.headers.authorization;
    if (this.reflector.getAllAndOverride<boolean>(PORTAL, [context.getHandler(), context.getClass()])) return this.canActivatePortal(request, authorization);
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

  // 포털: 항상 토큰 필수(dual 모드 우회 없음), 포털 realm·허용 클라이언트·코드 클레임 확인.
  private async canActivatePortal(request: AuthenticatedRequest, authorization: string | undefined) {
    if (!this.verifyPortal) throw new ServiceUnavailableException("Portal is not configured");
    if (!authorization?.startsWith("Bearer ")) throw new UnauthorizedException("Bearer token is required");
    const token = authorization.slice(7);
    let claims: AxJwtClaims;
    try { claims = await this.verifyPortal(token); }
    catch { throw new UnauthorizedException("Token verification failed"); }
    assertAllowedAzp(token, this.config.oidcPortalAllowedAzp);
    const supplierCode = tokenPartnerCode(token, "supplier_code"), customerCode = tokenPartnerCode(token, "customer_code");
    if (!supplierCode && !customerCode) throw new ForbiddenException("supplier_code or customer_code claim is required");
    request.portal = { actorId: claims.sub, companyCode: claims.companyCode, name: claims.preferredUsername, supplierCode, customerCode };
    return true;
  }
}
