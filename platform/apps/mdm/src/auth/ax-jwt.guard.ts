// MDM 인증 Guard — @ax/auth로 Keycloak JWT를 검증하고 쓰기에 RBAC(mdm operator 이상)를 강제한다 (ADR-006, 08 §6).
// 자체 세션·자체 사용자 인증 금지 — IAM이 SoR. AUTH_MODE=dual은 dev 한정(무토큰 통과).
import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AxTokenError, createVerifier, hasRole, hasRoleAtLeast } from '@ax/auth';
import type { AxRole } from '@ax/auth';
import type { AxJwtClaims } from '@ax/auth';
import { IS_PUBLIC_KEY } from './public.decorator';
import { ALLOW_ROLES_KEY } from './allow-roles.decorator';

const WRITE_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

export interface AuthedRequest extends Request {
  axClaims?: AxJwtClaims;
}

@Injectable()
export class AxJwtGuard implements CanActivate {
  private verifier?: (token: string) => Promise<AxJwtClaims>;
  private readonly mode = process.env.AUTH_MODE ?? 'oidc';

  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const header = req.header('authorization');
    if (!header) {
      if (this.mode === 'dual') {
        return true; // dev 호환 — 무토큰 통과. 운영은 oidc 고정.
      }
      throw new UnauthorizedException('인증 토큰이 필요합니다');
    }

    const token = header.replace(/^Bearer\s+/i, '');
    let claims: AxJwtClaims;
    try {
      claims = await this.getVerifier()(token);
    } catch (err) {
      const code = err instanceof AxTokenError ? err.code : 'VERIFY_FAILED';
      throw new UnauthorizedException(`토큰 검증 실패(${code})`);
    }
    req.axClaims = claims;

    // @AllowRoles(...)가 선언된 핸들러는 기본 mdm RBAC 대신 명시 목록으로 판정한다 (ADR-023 W-5).
    const allowed = this.reflector.getAllAndOverride<string[]>(ALLOW_ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (allowed?.length) {
      if (!allowed.some((role) => hasRole(claims, role as AxRole))) {
        throw new ForbiddenException(`허용 역할이 아닙니다(${allowed.join(', ')} 중 하나 필요)`);
      }
      return true;
    }

    if (WRITE_METHODS.has(req.method) && !hasRoleAtLeast(claims, 'mdm', 'operator')) {
      throw new ForbiddenException('mdm 쓰기 권한이 없습니다(operator 이상 필요)');
    }
    return true;
  }

  private getVerifier(): (token: string) => Promise<AxJwtClaims> {
    let verifier = this.verifier;
    if (!verifier) {
      const issuer = process.env.AX_OIDC_ISSUER;
      if (!issuer) {
        throw new UnauthorizedException('AX_OIDC_ISSUER 미설정');
      }
      verifier = createVerifier({ issuer, audience: process.env.AX_OIDC_AUDIENCE });
      this.verifier = verifier;
    }
    return verifier;
  }
}
