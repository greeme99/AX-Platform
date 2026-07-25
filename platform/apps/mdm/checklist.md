# apps/mdm — MDM NestJS 서비스 구현 체크리스트

기준. 06 ADR-002/004/005/007, 07 MDM 모델설계서, apps/mdm/openapi.yaml, db/migrations/001_mdm_init.sql

## 스캐폴딩
- [x] package.json (NestJS + Prisma 6 + @ax/event-schema)
- [x] tsconfig.json (데코레이터·메타데이터)
- [x] prisma/schema.prisma (DDL 정합 — items·boms·bom_lines·partners·partner_roles·uoms·code_rules)

## 공통 인프라
- [x] Prisma 모듈·서비스
- [x] RFC 9457 Problem Details 예외 필터 (ADR-004)
- [x] Idempotency-Key 인터셉터 (쓰기 멱등, ADR-004)
- [x] 채번 서비스 (code_rules 패턴)
- [x] Event Publisher (CloudEvents 봉투 @ax/event-schema, 과도기 로그 발행 — P1 Outbox 테이블화)

## 도메인
- [x] Item — 생성(DRAFT·채번)·조회·목록·수정, item.created/updated/deactivated 발행
- [x] Partner — 생성(biz_reg_no 중복 Q1)·조회·목록·수정, partner.created/updated 발행
- [x] BOM — 품목별 목록·생성(DRAFT)·릴리스(ACTIVE + bom.released 발행)

## 검증 (§8)
- [x] prisma validate (통과)
- [x] tsc --strict --noEmit 통과 (실 @nestjs·생성 Prisma client·@ax/event-schema 타입 기준)
- [ ] 런타임 E2E — DB 기동(pnpm install + prisma migrate/deploy) 후 수행 [후속]

## 스텁 대체 (2026-07-18)
- [x] 인증 연동 (ADR-006) — AxJwtGuard 전역, @ax/auth 재사용, @Public 헬스, 쓰기 RBAC(mdm operator+). tsc 통과
- [x] Transactional Outbox (ADR-005) — enqueue(tx)로 도메인 쓰기와 원자 적재, OutboxRelay.drain() 주기 발행. 3서비스 $transaction 재작성. prisma generate/validate + tsc 통과
- [ ] [후속] OutboxRelay 로그→실브로커, Idempotency 인메모리→DB/Redis, 감사(createdBy=claims.sub) 배선
