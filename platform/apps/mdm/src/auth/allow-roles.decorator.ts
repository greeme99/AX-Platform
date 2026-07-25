// 특정 핸들러에 한해 기본 RBAC(mdm operator 이상) 대신 허용 역할 목록을 지정한다.
// 용도. PLM 위임 엔드포인트처럼 타 도메인 역할이 호출해야 하는 내부 경로 (ADR-023 W-5).
// 주의. 이 데코레이터는 인증을 우회하지 않는다. 토큰 검증은 그대로 수행되고 역할 판정만 바뀐다.
import { SetMetadata } from '@nestjs/common';

export const ALLOW_ROLES_KEY = 'ax:allowRoles';

export const AllowRoles = (...roles: string[]) => SetMetadata(ALLOW_ROLES_KEY, roles);
