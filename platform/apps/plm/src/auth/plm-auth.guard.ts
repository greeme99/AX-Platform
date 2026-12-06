// @ax/auth OIDC 검증과 표준 PLM 역할 계층을 NestJS Guard로 연결한다.
import { createVerifier, hasRole, hasRoleAtLeast, type AxJwtClaims, type DomainRoleLevel } from "@ax/auth";
import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { loadAppConfig } from "../config/app-config";
import { IS_PUBLIC_KEY } from "./public.decorator";
import { REQUIRED_ROLE_KEY } from "./require-role.decorator";
import { REQUIRED_BUSINESS_ROLE_KEY, type PlmBusinessRole } from "./require-business-role.decorator";

const PLM_BUSINESS_ROLES: PlmBusinessRole[] = ["plm:engineer", "plm:reviewer", "plm:approver"];

export interface AuthenticatedRequest extends Request {
  claims?: AxJwtClaims;
}

@Injectable()
export class PlmAuthGuard implements CanActivate {
  private readonly config = loadAppConfig();
  private readonly verify = createVerifier({
    issuer: this.config.oidcIssuer,
    audience: this.config.oidcAudience,
  });

  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith("Bearer ")) {
      if (this.config.authMode === "dual") return true;
      throw new UnauthorizedException("Bearer token is required");
    }

    try {
      request.claims = await this.verify(authorization.slice(7));
    } catch {
      throw new UnauthorizedException("Token verification failed");
    }

    const businessRoles = this.reflector.getAllAndOverride<PlmBusinessRole | PlmBusinessRole[]>(
      REQUIRED_BUSINESS_ROLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (businessRoles) {
      const allowed = Array.isArray(businessRoles) ? businessRoles : [businessRoles];
      if (!allowed.some((role) => hasRole(request.claims!, role))) {
        throw new ForbiddenException(`${allowed.join(" or ")} role is required`);
      }
      return true;
    }

    const declared = this.reflector.getAllAndOverride<DomainRoleLevel>(REQUIRED_ROLE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const write = ["POST", "PUT", "PATCH", "DELETE"].includes(request.method);
    const minimum = declared ?? (write ? "operator" : "viewer");
    if (!write && request.claims.roles.includes("platform:auditor")) return true;
    if (!write && PLM_BUSINESS_ROLES.some((role) => hasRole(request.claims!, role))) return true;
    if (!hasRoleAtLeast(request.claims, "plm", minimum)) {
      throw new ForbiddenException(`plm:${minimum} role or higher is required`);
    }
    return true;
  }
}
