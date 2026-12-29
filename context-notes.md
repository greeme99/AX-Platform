# AX-Platform 컨텍스트 노트

작업 중 결정과 근거를 append 방식으로 기록한다.

## 2026-07-17 P0 착수

- **시나리오 B(2트랙) 기준선 확정.** 플랫폼 팀 상설 + 도메인 팀 1개 순차, 설계·계약만 선행 중첩. 총 기간 약 M24. (05 문서 §5.3)
- **AX-Platform 폴더 신설 근거.** 플랫폼 팀의 산출물(ADR, 공통 표준, 에이전트 템플릿)은 특정 도메인 폴더에 속하지 않으므로 별도 홈 필요. 전사 기준문서(번호 문서)는 기존 관례대로 Project_document에 둔다.
- **ADR은 8건 일괄 초안 후 승인.** 항목별 개별 승인보다 상호 의존성(스택↔레포↔API)이 있어 세트 검토가 효율적. Status는 전건 Proposed로 시작, EA Board(사용자) 승인 시 Approved 전환.
- **모노레포 코드 골격은 ADR 승인 후 착수.** ADR-003(레포 전략) 미승인 상태에서 코드를 만들면 재작업 위험. Configuration over Coding 원칙 준수.
- **에이전트 템플릿은 표준 1세트만 우선 작성.** 11개 시스템 × 3 에이전트 = 33개 파일 일괄 생성은 템플릿 검증 전엔 낭비. 템플릿 승인 후 일괄 적용.
- **모델 라인업 주의.** 05 문서 §7.2의 모델명(Opus 4.8/4.7/4.6, Sonnet 5/4.6, Haiku 4.5)은 사용자 지정 기준. 실제 가용 모델은 투입 시점에 확인 필요 [확인 필요].

## 2026-07-17 ADR 승인 후 실행

- **ADR 8건 전건 Approved 처리.** 사용자(EA Board) 승인. 06 문서 Baselined.
- **에이전트 표준 적용 방식.** 기존 33개 CLAUDE.md를 덮어쓰지 않음. ①루트 `.agent-templates/{planner,executor,evaluator}.md`에 Platform Standard 블록 추가 → 상속 구조인 7개 시스템(OMS·PLM·QMS·WMS·CRM·SCM·PP_MRP) 자동 적용. ②커스텀 파일인 4개 시스템(MES·EIS·ERP·R&D) 12개 파일에는 표준 참조 블록 append (중복 방지 grep 가드 포함).
- **모노레포 골격.** AX-Platform/platform/ 에 pnpm workspace + packages 5종(design-system, auth, api-client, event-schema, config) 스텁. JSON 파싱·tsc 5.5 --strict 타입체크 전건 통과. 의존성 설치는 실제 개발 착수 시(재현성 위해 lockfile은 첫 기능 커밋과 함께).
- **event-schema 첫 타입.** DomainEventEnvelope<T> (CloudEvents 1.0 필수 속성). Event type 명명 규칙 예시 `com.ax.{domain}.{entity}.{action}.v{n}` 포함.

## 2026-07-17 MDM 모델 설계

- **실사 기반 설계.** PP_MRP schema.prisma, MES api/prisma/schema.prisma, ERP PDM(5.3)의 실제 정의를 대조. 추정 없이 6개 충돌(ID 3원화, 유형 분류 불일치, BOM 버전 부재, 거래처 이중 모델, 스코프 부재, Float 정밀도) 도출.
- **핵심 결정.** UUID v7 + code 비즈니스 키, MES 5종 유형 표준 채택, Core+Extension 패턴(발주속성은 구매 소유), BOM 헤더+버전 표준(PP_MRP는 평면 뷰 소비), Partner+Role 통합, Decimal 표준.
- **PLM 이관 대비.** Event type을 도메인 중립(mdm)으로 유지해 P3에 발행 주체만 PLM으로 교체 — 소비자 계약 불변.
- **[확인 필요]** COMPONENT·CONSUMABLE 유형의 실데이터 존재 여부 — 이행 매핑 시 판정.

## 2026-07-17 MDM 구현 자산 (07 승인 후)

- **07 문서 Approved/Baselined.** Data Governance Council(사용자) 승인.
- **DDL.** apps/mdm/db/migrations/001_mdm_init.sql — mdm 스키마 8객체 + 뷰 3종 + 초기 UoM·채번규칙 시드. sqlglot(postgres) 19 stmt 파싱 통과. 실제 PG 인스턴스 검증은 MDM 서비스 구현 시 수행 [확인 필요].
- **Event.** packages/event-schema/src/mdm-events.ts — 6종 타입 + MDM_EVENT_TYPES 상수. Decimal은 문자열 직렬화(정밀도 보존). tsc --strict 통과.
- **OpenAPI.** apps/mdm/openapi.yaml — 6 paths, 14 schemas. openapi-spec-validator 통과. Idempotency-Key 필수 헤더, RFC 9457 Problem 스키마 — ADR-004의 첫 적용 사례로 이후 도메인 API의 참조 표준.
- **boms 테이블 컬럼 주의.** BOM 버전 문자열(version)과 낙관적 잠금 카운터(version_no)를 분리 — ERP PDM 공통컬럼 version과 충돌 회피.

## 2026-07-17 Design System v1

- **드리프트 발견·해소.** MES globals.css와 tailwind.config.ts의 토큰 값 불일치(navy-700, status 색) → tailwind.config.ts를 정본 채택, README에 이력 기록. MES P1 수렴 시 CSS 변수 교체 필요.
- **도메인 경계 원칙.** MES StatusBadge의 도메인 상태맵(PLANNED 등)은 플랫폼으로 가져오지 않고, Badge에 statusMap 주입 방식으로 범용화. KpiCard는 lucide 의존을 인라인 SVG로 제거.
- **검증.** react 19 + clsx + tailwind-merge 실제 설치 후 tsc --strict 통과. peerDep은 react 18/19 겸용(수렴기 MES가 18).

## 2026-07-17 P0 잔여 완료 (IAM + MES PoC 계획)

- **08 IAM 설계.** 단일 Realm(ax-enterprise) + company_code 클레임 구분. 역할 `{domain}:{role}` 4단계 패턴 표준화. 민감도 0~3 등급을 JWT sensitivity_clearance로 운반, OpenAPI x-sensitivity 필드 마스킹 방식. packages/auth에 클레임·검사 함수·감사 페이로드 타입 구현(tsc 통과). MES User 테이블은 수렴 시 프로파일 캐시로 강등.
- **09 MES PoC 계획.** WP1 토큰교체(워밍업) → WP2 SSO → WP3 Gateway → WP4 Event 1종(production-result). 성공기준 1순위는 기존 E2E 무중단. 총 3주 추정, WP별 모델 할당 명시. MDM 참조 전환(4단계)은 PoC 제외 — MDM 서비스 가동 후.
- **P0 체크리스트 전 항목 완료.** 잔여는 에이전트 온보딩 게이트(검증 테스트 10종)와 P1 작업(MDM 서비스 구현, PP_MRP 매핑 PoC, MES PoC 실행).

## 2026-07-17 08·09 승인 + MES PoC WP1 실행

- **08(IAM)·09(PoC) Approved.** 사용자 승인.
- **WP1 완료 (검증 범위 명시).** ①mes-portal에 @ax/design-system을 file: 의존으로 설치(dist 빌드 후). ②tailwind.config.ts를 presets:[axPreset] 방식으로 전환, 중복 토큰 정의 제거. ③globals.css CSS 변수 드리프트 정정(navy-700 #1E2D5A, navy-600 #263570, status 3색을 tokens.ts 값으로).
- **검증.** Tailwind CLI 빌드 성공(preset 로드 정상), 생성 CSS에 정정 토큰 값 반영 확인(grep). design-system 패키지 tsc 통과.
- **[후속 필요] Next 전체 빌드.** 샌드박스 마운트 FS에서 next build가 과도하게 느려 중단. 사용자 로컬에서 npm run build 1회 실행으로 최종 확인 권장. WP1 성공기준(주요 화면 육안 비교)도 로컬 dev 서버에서 확인.
- **모노레포 편입 대비.** file: 의존은 과도기 방식. MES가 apps/로 편입되면 workspace 프로토콜로 교체.

## 2026-07-17 WP2-a. Keycloak dev 환경 기동

- **infra/keycloak/.** docker-compose.yml(Keycloak 26.0, start-dev --import-realm, 포트 8081 — MES 3000/4000과 회피) + realm-export/ax-enterprise-realm.json.
- **realm 구성.** 08 문서 §2~4 그대로 — 역할 11종(platform 3 + mes 4 + mdm 4), 클라이언트 ax-mes-web(public, PKCE S256)·ax-mes-api(service account), ax-claims 스코프(company_code, plant_codes, sensitivity_clearance, roles 매퍼), dev 사용자 2명(dev.admin clearance 3 / dev.operator clearance 1, 최초 로그인 시 비밀번호 변경 강제 temporary:true).
- **검증.** OIDC discovery 응답 정상(PKCE S256 포함), realm import 성공 로그, client_credentials 토큰 발급 OK(exp 900s = 08 문서 Access 15분).
- **보안 주의.** admin/admin과 클라이언트 secret은 dev 전용 하드코딩 — 운영 전 Secret 관리 필수 (compose 주석 명시).
- **다음.** WP2-b — mes-portal 로그인의 OIDC 전환 + NestJS Guard(packages/auth) 적용. User 테이블 프로파일 캐시 강등 포함, 변경량 커서 planner 계획(task-plan) 선행.

## 2026-07-17 WP2-b 1단계 완료 (packages/auth 검증 모듈)

- **실사 핵심.** 프론트 next-auth 4.24 + Credentials(+데모 모드), 세션 소비는 useAuth 훅 1곳 집중 → 훅 인터페이스 유지로 화면 무수정 전환 가능. 백엔드 JwtAuthGuard는 사실상 무검증(MVP) — SSO 전환이 보안상 시급. task-plan-wp2-sso.md(AX-MES/)에 4단계 계획.
- **구현.** verify.ts(jose JWKS 검증 createVerifier + parseClaims + AxTokenError 4종), role-map.ts(mapRolesToPermissions, MES_ROLE_PERMISSIONS — 기존 DEFAULT_ROLES 권한셋 보존, toLegacyRoleCode). auth 0.2.0.
- **realm 보완.** 클라이언트 2종에 ax-claims 스코프 defaultClientScopes 할당 (사용자 토큰에 커스텀 클레임 탑재 조건).
- **검증.** 단위테스트 9/9 통과 — 순수 로직 7건(샌드박스) + 실 Keycloak JWKS 2건(사용자 Mac). 서비스 토큰은 서명 통과 후 INVALID_CLAIMS가 규약상 정상(사용자 클레임 부재) — 테스트에 근거 주석.
- **다음.** 2단계 mes-api AxJwtGuard(dual-mode) + keycloak_sub 마이그레이션 → 3단계 mes-portal KeycloakProvider.

## 2026-07-17 WP2-b 2단계 완료 (mes-api AxJwtGuard)

- **발견.** 기존 JwtAuthGuard는 정의만 있고 글로벌 등록이 없었음 — API 전체가 무보호였다. AxJwtGuard가 최초의 실효 인증.
- **구현.** guards/ax-jwt.guard.ts — AUTH_MODE(legacy/dual/oidc) 3모드, @ax/auth의 createVerifier·역할매핑 사용, legacy HMAC 토큰 검증(timingSafeEqual), @Public 데코레이터 존중. app.module에 APP_GUARD 글로벌 등록. User.keycloakSub 컬럼 추가.
- **dual 모드 정책.** 무토큰 통과(현행 호환 — E2E 무중단), Bearer 제시 시엔 엄격 검증(위조 401). PoC 판정 후 oidc 고정으로 무토큰 차단.
- **검증.** nest build 성공 + 스모크 4/4 — 무토큰 200, 위조 Bearer 401, 서비스 토큰 401(사용자 클레임 규약), @Public 200. Guard 활성 로그 확인.
- **[후속]** prisma migrate dev가 shadow DB 권한으로 실패 → db push로 적용. 운영 전 정식 마이그레이션 파일 생성 필요. DB 계정에 CREATEDB 권한 부여 또는 shadowDatabaseUrl 구성.
- **다음.** 3단계 — mes-portal KeycloakProvider + 클레임 변환 콜백(useAuth 인터페이스 유지).

## 2026-07-17 WP2-b 3단계 구현 완료 (mes-portal SSO — E2E 대기)

- **auth.ts.** KeycloakProvider 추가(public client + PKCE S256, token_endpoint_auth_method: none). jwt 콜백에서 Keycloak 클레임 → 기존 AuthUser 형태 변환(@ax/auth의 toLegacyRoleCode·mapRolesToPermissions 재사용 — useAuth 무수정 원칙). refresh_token 자동 갱신(만료 60초 전, Access 15분 대응). authSource(keycloak|legacy) 구분.
- **login page.** Credentials 폼 아래 "SSO 로그인 (사내 통합계정)" 버튼 — 데모 모드 제외 조건. signIn('keycloak').
- **의존.** mes-portal에 @ax/auth file: 설치. tailwind.config 캐스트 수정(as unknown as Config).
- **검증.** tsc --noEmit 통과(EXIT=0).
- **[대기] 런타임 E2E.** Desktop Commander 안전 분류기 일시 불가로 dev 서버 기동 중단. 재개 시 절차 — ①portal·api·keycloak 3서버 기동 확인 ②브라우저 localhost:3000/login → SSO 버튼 → Keycloak 로그인(dev.admin/<password from .env.dev>, 최초 비밀번호 변경) → 포털 복귀 ③useAuth roleCode=ADMIN 확인 ④API 요청 Bearer가 Keycloak 토큰인지 확인(AxJwtGuard source=keycloak).

## 2026-07-18 ADR-014 P2 도메인 Event 등록 (event-schema 0.2.0)

- **후속 실행 1/3.** 06 ADR-014(EA Board) 절차에 따라 P2 발행 Event를 `packages/event-schema`에 등록. wms-events.ts(3종)·scm-events.ts(4종)·ppmrp-events.ts(3종) 신설, index.ts에 재export + `DOMAIN_TOKENS`(11종) 상수 추가. 총 16종(mdm 6 포함).
- **명명 정합.** context.md의 제안명 중 `mdm.item.upserted`·`mdm.bom.published`는 실제 등록명 `mdm.item.updated`·`mdm.bom.released`와 달라, 신규 파일의 소비 참조는 실제 등록명 기준으로 맞춤. context.md의 Event(안)은 등록명과 대사 필요 [후속].
- **페이로드.** 계약 등록용 최소 스키마로 정의(Decimal은 문자열 직렬화 관례 유지). 상세 필드는 P2 도메인 설계에서 확정 — 각 파일 헤더에 명시.
- **검증.** tsc 5.5.4 --strict --noEmit 통과(EXIT=0). 버전 0.1.0→0.2.0.
- **[주의]** 샌드박스에서 typecheck용 `npm install typescript --no-save` 후 node_modules 제거가 권한 오류로 실패 — event-schema/node_modules 잔존. pnpm workspace 설치 시 정리됨. 커밋 대상 아님(gitignore 확인 권장).

## 2026-07-18 ADR-014 ERP 구매 Event 대조 (후속 2/3)

- **실사 결과.** ERP는 구매(MM) 모듈 설계 보유 — 구매요청(PR, MM-001)·구매발주(PO, MM-002)·입고, Purchase Order 엔티티(2.1 기능정의서 v2, 2.3 ERD v2). 그러나 CloudEvents 기반 Event 계약은 미정의(1.5 인터페이스정의서는 연계 시스템 목록만, 5.2 OpenAPI 125줄에 PO 경로 없음, 2.8 아키텍처는 Kafka/RabbitMQ 개념만 언급).
- **판정.** ADR-014 "부재 시 신규 등록"에 해당. ERP 구매 Event는 ERP 소유로 ERP P1 구현 시 신규 발행한다. 후보 `com.ax.erp.purchase-order.issued.v1`·`com.ax.erp.purchase-order.changed.v1`.
- **조치.** SCM purchase-control은 이 후보 Event를 구독 대상으로 기록. erp-events.ts는 도메인 소유(ERP)이므로 본 세션에서 임의 생성하지 않음(소유권·근거 없는 선점 방지). ERP 팀과 발행 시점·페이로드 확정 후 등록.

## 2026-07-18 MDM NestJS 서비스 구현 (P1)

- **apps/mdm 구현 완료.** OpenAPI(items·boms·partners)·DDL 정합 NestJS 서비스. 26개 소스, 공통 인프라(Prisma·RFC9457·Idempotency·채번·EventPublisher) + Item/Partner/BOM 도메인. mdm Event 6종 발행, @ax/event-schema 소비.
- **검증.** prisma validate + tsc --strict --noEmit 통과(실 의존성 기준, 격리 node_modules). 상세는 apps/mdm/context-notes.md.
- **[주의]** 샌드박스 pnpm 부재로 런타임 미기동 — 사용자 환경 pnpm install + DB 기동 시 E2E. Idempotency/Outbox는 과도기 구현(P1 강화).

## 2026-07-18 MES PoC 잔여 마무리 (WP3/WP4)

- **WP4 실적 Event 등록.** `com.ax.mes.production-result.recorded.v1`을 event-schema(mes-events.ts, v0.3.0)에 등록 — ADR-014 카탈로그 갭 해소. 총 17종. tsc 통과. 발행 설계(Outbox·source /domains/mes) 09 §8 확정, MES api 발행 구현은 [후속].
- **WP3 Gateway 설정.** infra/gateway(nginx.conf·docker-compose·README). /api/v1/mes/* 라우팅 + 직접 접근 차단 + 1차 토큰 게이트, 서비스 2차 AxJwtGuard. 런타임 스모크는 기동 후.
- **09 문서 §8 진행 현황 추가.** WP1 완료 / WP2 코드완료·E2E대기 / WP3 설정제공 / WP4 계약등록. 런타임 게이트는 DB·Keycloak·dev 서버 필요로 사용자 환경 수행.
- **[주의]** 샌드박스는 dev 서버·DB 미기동이라 런타임 검증 불가. 계약·설정·타입 정합만 확인.

## 2026-07-18 MDM 스텁 대체 (우선순위 1·2)

- **1 인증(ADR-006).** MDM에 AxJwtGuard 전역 적용 — @ax/auth 재사용, 쓰기 RBAC(mdm operator+), @Public 헬스. 무인증 마스터 쓰기 구멍 제거.
- **2 Transactional Outbox(ADR-005).** EventPublisher를 tx 원자 적재로 전환 + OutboxRelay 주기 발행. 로그 발행 스텁을 신뢰 backbone(at-least-once)으로 대체. 상세 apps/mdm/context-notes.md.
- **검증.** tsc --strict + prisma generate/validate 통과(격리 env). 런타임은 DB·Keycloak 기동 후.

## 2026-07-18 ERP Core 착수 (수주 벌티컬 V1)

- **착수.** OMS→ERP 흡수(ADR-015) 반영해 ERP Core 착수. baseline v2 확정, Platform Standard 정합성 검토(12 문서). apps/erp 신규(NestJS+Prisma, apps/mdm 패턴 재사용).
- **벌티컬.** Customer + SalesOrder(등록·확정·취소). 확정 시 sales-order.confirmed + shipment-instruction.issued 원자 발행(ADR-016, WMS 구독). event-schema v0.4.0 erp 6종 등록(총 23종).
- **검증.** prisma validate + tsc --strict 통과(격리 env). 상세 apps/erp/context-notes.md.
- **[후속]** V2~V4(부분출하·MM·FI·Order-to-Cash), 런타임은 DB·Keycloak 기동 후.

## 2026-07-18 브링업 사전 하드닝 (런타임 실행 전 리스크 제거)

- **prisma↔DDL 정합성 대사.** mdm 8모델·erp 13모델의 @map 컬럼을 DDL과 대사 — prisma 기대 컬럼이 모두 DDL에 존재(FATAL 0). 런타임 컬럼 불일치 리스크 없음.
- **런북 gap 수정(13 문서).** ①`prisma generate` 누락 추가(없으면 @prisma/client 모델 부재로 부팅 실패) ②erp `package.json`에 `start:dev` 스크립트 추가(런북이 호출하나 부재였음) ③mdm·erp에 `nest-cli.json` 추가(nest CLI 설정 마찰 제거).
- **의존 확인.** @ax/auth→jose 선언됨, @ax/event-schema 무런타임의존. DDL 적용 순서 FK 의존성 안전(erp 001→004 앞 마이그레이션 테이블만 참조).
- **결론.** 정적으로 잡을 수 있는 첫 실행 실패 요인 제거 완료. 남은 검증은 사용자 환경 런북 실행(런타임). 실행 오류 시 로그 기반 디버깅.

## 2026-07-18 런타임 검증 (pglite = 실 PostgreSQL WASM) — DDL + Order-to-Cash SQL

- **방법.** 샌드박스에 Docker/root 불가(sudo no-new-privileges) → `@electric-sql/pglite`(PostgreSQL 18.3 WASM 인프로세스)로 실 postgres 엔진 확보.
- **결과(총 FAIL 0).** ①mdm·erp DDL 6종 전부 무오류 적용(스키마·FK 순서·타입·CHECK·부분 인덱스·뷰·시드) ②Order-to-Cash 21스텝 SQL 전부 성공(품목→고객→수주→확정→출하지시→출고반영→상태→BillingDue→Invoice→AR→매출인식) ③최종 상태 정확(SO=ISSUED, SOL.issued=10, INV.total=10000, BillingDue=BILLED) ④제약 정상 거부(status CHECK, 고객 FK, inbox 멱등 PK 중복).
- **의의.** 정적 대사가 못 잡는 실런타임 DDL·데이터 플로우·제약을 실제 postgres로 증명. 최대 리스크(DDL 정합·O2C 실행성)를 해소.
- **남은 런타임 갭(사용자 환경 필요).** NestJS 부팅(DI·데코레이터), Prisma client 런타임 쿼리, Keycloak 인증, OutboxRelay 타이머, 서비스 간 HTTP 이벤트 전달, pnpm workspace 링크. 이는 13 런북 실행으로 검증.

## 2026-07-18 PLM G0 승인 + ERP↔WMS E2E 통합 준비

- **PLM G0 승인(06 ADR-017, v1.5).** Codex의 AX-PLM G0 개발계획 검토·승인. 배포(apps/plm)·소유권(제품구조·EBOM·ECO 원천)·경계(R&D/MES/ERP/WMS/QMS 분리)·NPI Governance(R&D 실행/PLM Release Gate)·Event(mdm 승계·source만 전환, P3 Cutover) 확정. 06 ADR 17건.
- **ERP↔WMS E2E 통합(14 문서).** 브로커 없이 양방향 HTTP 연결. ERP OutboxRelay에 HTTP 포워딩 추가(EVENT_RELAY_MAP: eventType→URL) — 출하지시를 WMS 수신 엔드포인트로 POST. WMS(Codex)는 출하지시 수신 엔드포인트 + goods-issue 발행(refType/refId) 구현 필요. ERP 측 tsc 통과.
- **[후속]** 양 런타임 기동 후 14 문서 §3 E2E 실행(수주잔량·Billing Due 검증). 실브로커 도입 시 HTTP→pub/sub 교체(계약 불변).
