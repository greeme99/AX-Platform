# apps/mdm 컨텍스트 노트

## 2026-07-18 MDM 서비스 구현 착수 (P1)

- **범위 결정.** OpenAPI(items·boms·partners)와 DDL 전체를 구현 대상으로 삼되, 승인 워크플로(Q4)·발주/제조/원가 Extension은 소유 도메인(구매·MES·ERP)의 몫이라 제외(06 ADR-009). 상태 전이는 단순 반영(DRAFT→ACTIVE)하고 승인 흐름은 후속.
- **스택.** NestJS + Prisma 6 + PostgreSQL (ADR-002). DB는 DDL(001_mdm_init.sql)로 생성되므로 Prisma는 varchar+check 컬럼을 String으로 매핑(PG enum 생성 회피, 값 검증은 DTO class-validator).
- **Event.** @ax/event-schema의 mdm 6종을 발행. 과도기 EventPublisher는 CloudEvents 봉투 생성 후 로그 발행 — P1에 Transactional Outbox 테이블로 대체(ADR-005 at-least-once).
- **멱등.** Idempotency-Key를 인메모리 스토어로 처리(과도기). P1에 Redis/DB 스토어로 대체.
- **검증 방침.** DB 미기동 환경이므로 prisma validate + tsc 타입체크로 계약 정합을 확인. 런타임 E2E는 DB 기동 후.

## 2026-07-18 구현 완료 + 검증

- **구현.** 26개 소스 파일 — 공통(Prisma·Problem·Idempotency·채번·EventPublisher·enums) + Item(생성 채번·조회·목록·수정)·Partner(중복검출·역할·수정)·BOM(목록·생성·릴리스) + app/main. 전역 Idempotency 인터셉터, ValidationPipe, RFC9457 필터.
- **채번.** code_rules 패턴 렌더(`{TYPE:2}`·`{SEQ:6}`). ITEM은 유형 접두어(PD/SP/RM/CM/CS), PARTNER는 `PT-{SEQ:5}`.
- **Event.** 쓰기 시 mdm 6종 발행(create→ITEM_CREATED, status INACTIVE/OBSOLETE→ITEM_DEACTIVATED, BOM release→BOM_RELEASED). Decimal은 문자열 직렬화.
- **검증.** ①`prisma validate` 통과 ②`tsc --strict --noEmit` 통과 — 실제 @nestjs 10·생성된 Prisma client(6.19)·@ax/event-schema(dist) 타입 기준. 샌드박스는 pnpm 부재로 격리(/tmp) node_modules에서 타입체크 수행.
- **[후속]** 런타임 E2E — 사용자 환경에서 `pnpm install` → DDL 또는 `prisma migrate`로 mdm 스키마 생성 → `pnpm -F @ax/mdm start`. Idempotency 인메모리·Event 로그 발행은 P1에 Redis/DB·Transactional Outbox로 대체.
- **상태 전이.** ACTIVE 승인 워크플로(07 Q4)는 미구현 — 현재 status를 단순 반영. 발주/제조/원가 Extension은 소유 도메인(구매·MES·ERP) 몫으로 제외(ADR-009).

## 2026-07-18 스텁 대체 1·2 — 인증 + Transactional Outbox

- **인증(ADR-006, 우선순위 1).** `AxJwtGuard`(전역 APP_GUARD) — @ax/auth `createVerifier`로 Keycloak JWT 검증, `@Public`(헬스) 예외, 쓰기(POST/PATCH/PUT/DELETE)는 `hasRoleAtLeast(mdm, operator)` 강제. `AUTH_MODE=dual`은 dev 무토큰 통과, 운영 oidc 고정. `AX_OIDC_ISSUER`/`AX_OIDC_AUDIENCE` 환경변수.
- **Transactional Outbox(ADR-005, 우선순위 2).** `EventPublisher.enqueue(tx, ...)`로 도메인 쓰기와 같은 트랜잭션에서 `mdm.outbox`에 적재(원자). `OutboxRelay.drain()`이 미발행 행을 발행(과도기 로그)·`published_at` 마킹, 실패 시 attempts 증가. `main.ts`에서 주기 실행(`OUTBOX_RELAY_MS`). Item/Partner/BOM 3서비스 create/update/release를 `$transaction`으로 재작성.
- **DDL.** `002_mdm_outbox.sql` — `mdm.outbox`(payload jsonb) + 미발행 부분 인덱스.
- **검증.** prisma generate/validate + tsc --strict 통과(격리 env, 인증·Outbox 포함).
- **[후속]** OutboxRelay 로그 발행 → 실제 브로커(Redis Streams/NATS). Idempotency 인메모리 → DB/Redis. 감사(createdBy=claims.sub) 배선.
