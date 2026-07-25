// Archive 인증 Guard — @ax/auth로 Keycloak JWT를 검증한다 (ADR-006, 08 §6, 문서 26 §4.3).
//   - 수집(POST /internal/events/archive): 모든 도메인이 발행자이므로 인증된 토큰이면 허용한다.
//   - 조회(GET /events): @RequireRoles('platform:auditor','platform:admin') 로 제한한다.
// 자체 세션·자체 사용자 인증 금지 — IAM이 SoR. AUTH_MODE=dual은 dev 한정(무토큰 통과).
import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AxTokenError, createVerifier, hasRole } from '@ax/auth';
import type { AxJwtClaims, AxRole } from '@ax/auth';
import { IS_PUBLIC_KEY } from './public.decorator';
import { REQUIRE_ROLES_KEY } from './require-roles.decorator';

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
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const header = req.header('authorization');
    if (!header) {
      if (this.mode === 'dual') return true; // dev 호환 — 무토큰 통과. 운영은 oidc 고정.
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

    // @RequireRoles(...)가 선언된 핸들러(조회)만 역할을 검사한다. 나머지(수집)는 인증만으로 통과.
    const required = this.reflector.getAllAndOverride<string[]>(REQUIRE_ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (required?.length && !required.some((role) => hasRole(claims, role as AxRole))) {
      throw new ForbiddenException(`허용 역할이 아닙니다(${required.join(', ')} 중 하나 필요)`);
    }
    return true;
  }

  private getVerifier(): (token: string) => Promise<AxJwtClaims> {
    let verifier = this.verifier;
    if (!verifier) {
      const issuer = process.env.OIDC_ISSUER ?? process.env.AX_OIDC_ISSUER;
      if (!issuer) throw new UnauthorizedException('OIDC_ISSUER 미설정');
      verifier = createVerifier({ issuer, audience: process.env.OIDC_AUDIENCE });
      this.verifier = verifier;
    }
    return verifier;
  }
}
