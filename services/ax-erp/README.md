# AX-ERP Core (Rust)

`AX-Platform/platform/apps/erp`(Wave 1 O2C, NestJS 10 + Prisma 6)를 `AX-WMS` · `AX-CRM` · `AX-EHS` 표준 스택(**Rust 2021 + Axum 0.7 + sqlx 0.8 + PostgreSQL `erp` 스키마**)으로 전환한 정식 ERP 코어 워크스페이스입니다.

전체 전환 전략과 Phase 2 흡수 로드맵은 [docs/rust-migration-plan.md](../docs/rust-migration-plan.md)를 참고하세요.

## 워크스페이스 구성

| Crate / 경로 | 역할 |
|---|---|
| `migrations/0001_wave1_o2c.sql` | PostgreSQL `erp` 스키마 (Prisma 15개 모델 1:1 + `code_rules` 시드) |
| `crates/erp-core` | 설정, DB 풀, RFC 7807 에러, `code_rules` 채번, `DomainEventEnvelope`, Inbox/Outbox |
| `crates/erp-domain` | Wave 1 O2C 엔티티, DTO, 상태 전이 정책, 이벤트 페이로드, 단위 테스트 |
| `crates/erp-master-sync` | MDM 품목/거래처 · WMS 창고 · CRM 인계 멱등 소비 핸들러 |
| `crates/ax-erp-api` | Axum 0.7 HTTP API (`:4020`) |
| `crates/ax-erp-worker` | Transactional Outbox HTTP Relay 워커 |

## 환경 변수

| 변수 | 기본값 | 설명 |
|---|---|---|
| `DATABASE_URL` | `postgresql://greeme:CHANGE_ME@127.0.0.1:15432/axedp` | 중앙 PostgreSQL 연결 문자열 |
| `PORT` | `4020` | `ax-erp-api` 바인딩 포트 |
| `INTERNAL_EVENT_SECRET` | *(미설정 시 검증 생략)* | `X-Internal-Event-Secret` 헤더 검증 값 |
| `WMS_SHIPMENT_INSTRUCTION_URL` | *(선택)* | `ax-erp-worker`가 `erp.shipment-instruction.issued`를 전달할 WMS 엔드포인트 |
| `OUTBOX_POLL_MS` | `2000` | Outbox 폴링 주기(ms) |
| `AUTH_REQUIRED` | `true` | 업무 API(`/customers`, `/sales-orders`, `/invoices`)에 Keycloak RS256 JWT 검증 강제 |
| `KEYCLOAK_ISSUER` | `http://localhost:8081/realms/ax-enterprise` | Keycloak Realm Issuer URL |
| `KEYCLOAK_JWKS_URL` | *(선택: `{issuer}/protocol/openid-connect/certs`)* | JWKS 엔드포인트 직접 지정 시 사용 |
| `KEYCLOAK_AUDIENCE` | *(선택)* | JWT `aud` 클레임 검증 대상 |

## 실행 및 검증

```bash
cd services

# 컴파일 및 단위 테스트
cargo check --workspace
cargo test --workspace

# Docker PostgreSQL 16 + 임시 RS256 JWKS 기반 Wave 1 O2C E2E (19개 항목)
./tests/e2e/run_wave1_o2c_e2e.sh

# 스키마 적용 (PostgreSQL)
psql "$DATABASE_URL" -f migrations/0001_wave1_o2c.sql

# API / Worker 기동
cargo run --bin ax-erp-api
cargo run --bin ax-erp-worker
```
