// @RequireRoles — 지정 역할 중 하나를 요구한다. 미선언이면 인증만 확인한다.
// 아카이브 수집은 모든 도메인 서비스가 발행자이므로 역할을 좁히지 않고, 조회만 platform:auditor/admin으로 제한한다.
import { SetMetadata } from '@nestjs/common';

export const REQUIRE_ROLES_KEY = 'ax:requireRoles';

export const RequireRoles = (...roles: string[]) => SetMetadata(REQUIRE_ROLES_KEY, roles);
