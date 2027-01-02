# AX-EP 개발 표준 규칙집 (Development Standards)

| 항목 | 내용 |
|---|---|
| 문서 ID | AX-EP-STD-001 |
| 버전 | v2.0 (2027-01-01) |
| 관리 주체 | **AX-IMP** (전산팀 MIS). 이 문서는 IMP 화면의 `6. 개발 표준 규칙집` 탭에서 열람하며 개정도 IMP 담당이 수행한다. |
| 원본 파일 | `AX-Platform/platform/apps/all-in-one-portal/dev-standards.md` (단일 원본, 복제 금지) |
| 적용 대상 | 기존 13개 모듈과 신규 모듈(AX-PM, AX-EHS) 및 향후 추가되는 모든 모듈 (Rust 모듈 IMP, AMP, HRP, FPnMRP, CRM, EHS, WMS 포함) |
| 상위 기준 | 06 Platform Standard ADR(v1.11), 루트 `AGENTS.md`, 사용자 지시 |

> 신규 모듈은 착수 전 8장 체크리스트를 통과해야 하며, 규칙 변경이 필요하면 코드 수정 전에 IMP 담당에게 개정을 요청한다.

## 1. 우선순위와 개정 절차

1. 사용자의 현재 지시와 승인된 프로젝트 의사결정
2. 06 Platform Standard ADR 의 Approved 또는 Baselined ADR
3. 이 규칙집 (UI·인증·연계 공통 규칙)
4. 모듈별 `CLAUDE.md`, `context.md`, `task-plan.md`

규칙 ID 는 `STD-영역-번호` 형식이며 삭제하지 않고 `Deprecated` 로 표기한다. 개정할 때는 10장 이력에 일자, 변경 규칙, 사유를 기록한다.

## 2. 아키텍처·기술 표준 (기존 ADR 승계)

| 규칙 ID | 영역 | 규칙 | 근거 |
|---|---|---|---|
| STD-ARC-01 | Frontend | Next.js 단일 LTS + React 19 + TypeScript strict + Tailwind. 기간 업무·복잡 UI(`EHS`, `EIS`, `CRM` 확장 등) 필수. 관리·CRUD 중심 Mother 모듈(`IMP`, `AMP`, `HRP`, `Portal`)만 정적 HTML/JS 예외 허용 | ADR-001, ADR-026 |
| STD-ARC-02 | Backend | 도메인 서비스는 NestJS + Prisma 6 + PostgreSQL. 스키마 분리, Shared Schema 금지. AI 계층만 Python 허용 | ADR-002, 008 |
| STD-ARC-03 | Repo | 모노레포 `packages/`(design-system, auth, api-client, event-schema, config) + `apps/`. `packages` 는 플랫폼 팀 소유이며 직접 수정 금지, 백로그로 제안 | ADR-003 |
| STD-ARC-04 | API | REST + OpenAPI 3.1, `/api/v1/`, RFC 9457 오류 모델, 쓰기 API 는 Idempotency-Key, Contract-First | ADR-004 |
| STD-ARC-05 | Event | CloudEvents 1.0, 명명 `com.ax.{domain}.{entity}.{action}.v{n}`, Outbox, 멱등 소비, DLQ | ADR-005, 014 |
| STD-ARC-06 | IAM | OIDC SSO(Keycloak), JWT 검증은 `packages/auth`, 자체 사용자 테이블·세션 금지 | ADR-006 |
| STD-ARC-07 | 데이터 | 데이터 소유권 매트릭스 준수. 타 도메인 DB 직접 JOIN, FK, Dual Write 금지 | ADR-007, 009~011 |
| STD-ARC-08 | 검증 | E2E 관통 판정은 우회 없이 실제 연동으로 수행한다 (P-B5~P-B8) | ADR-022 |
| STD-ARC-09 | 협업 | 변경 소유권과 병행 개발 규칙을 따른다. 타 시스템 코드는 승인된 API·Event 계약과 Mock 으로만 연계한다 | ADR-021 |
| STD-ARC-10 | Rust 모듈 | Rust 2021 + Cargo Workspace 멀티 Crate(Axum·SQLx, `STD-ARC-02` 예외)로 개발하는 모듈은 OpenAPI 계약, CloudEvents, Keycloak JWT 검증, PG 단일화(`STD-ARC-12`), 마스터데이터 4대 불변식(`STD-ARC-13`)을 동일하게 따른다. 적용 대상: `IMP`, `AMP`, `HRP`, `FPnMRP`, `CRM`, `EHS`, `WMS`, `SCM`, `QMS` | 협업 문서, CRM-STD-REQ-001, REQ-EHS-01, REQ-WMS-01, ADR-027 |
| STD-ARC-11 | 데이터 | 회사코드(`company_code`) 표준값은 `AX`, 기본 사업장(`plant_code`)은 `P01`(다사업장 `P02` 등 확장)이며 법인·사업장 SSOT는 `MDM`(`mdm.companies`, `mdm.plants`)이다. Keycloak 사용자·서비스 클라이언트 시드와 포털 업무 기본값도 이 값을 쓴다 | 2026-12-12 결정, 2026-12-14 개정 |
| STD-ARC-12 | DB 표준 | 전 모듈 운영 DB는 중앙 PostgreSQL(`ax-postgres :15432`)로 단일화한다. 기본은 `axedp` 내 모듈별 전용 스키마 분리(`mdm`, `erp`, `wms`, `plm`, `crm`, `qms`, `ppmrp`, `scm`, `hrp`, `amp`, `imp`, `eis`, `pm`), 독립 모듈은 전용 DB(`mes_db`, `axplatform`, `erp_proto`)를 사용한다. 운영 환경에서 SQLite·로컬 파일 JSON 캐시 사용을 금지한다(단위 테스트용 인메모리/SQLite 폴백만 허용) | ADR-002, 2026-12-14 결정 |
| STD-ARC-13 | 마스터데이터 | 영역별 SSOT(MDM: 조직·품목·EBOM·거래처·UoM·공통코드, WMS: 창고·로케이션, MES: 공정·설비, HRP: 부서·사원, QMS: 불량·검사특성 코드 G10)를 단일 쓰기 원장으로 삼는다. 소비 모듈은 `X-Internal-Event-Secret` 검증, `event_id` 멱등, 비즈니스 코드+SSOT UUID 이중 키 Upsert, 단조 버전 가드(`NOOP_STALE`), `GET /api/v1/mdm/snapshot` Pull 부트스트랩을 준수하며 정합성은 `docs/orchestrator/MASTER_DATA_STANDARD.md` 및 `scripts/verify-master-sync.sh`로 판정한다 | ADR-007, ADR-025, 2026-12-14 결정 |

## 3. 플랫폼 레지스트리

| 모듈 | Web | API | Keycloak client | 비고 |
|---|---|---|---|---|
| AX-EP Portal | 3010 | - | `ax-platform-web` | All-in-One 진입점 |
| AX-MES | 3000 | 4000 | `ax-mes-web` | PG 전용 DB `mes_db` |
| AX-PLM | 3001 | 4040 | (예정) `ax-plm-web` | PG `axedp.plm` |
| AX-PM | 3005 | (Next route handlers, 3005 동일 포트) | (예정) `ax-pm-web` | 기술특허 게이트 · 포털 순서 R&D↔PLM 사이 · PG `axedp.pm` |
| AX-WMS | 3002 | 4030 | `ax-wms-web` | Next.js LTS standalone(`STD-ARC-01`) + Rust 6-Crate(`STD-ARC-10`, 독립 Git `AX-WMS/`, 컷오버 후 `apps/wms` 은퇴) · PG `axedp.wms` · 창고/로케이션 SSOT |
| AX-CRM | 3003 | 4060 | `ax-crm-web` | Rust · 정적 UI(`AX-CRM/portal/crm.html`)를 서비스가 3003에서 서빙 · PG `axedp.crm` |
| AX-QMS | 3004 | 4070 | `ax-qms-web` | Rust 4-Crate(`AX-QMS/services`, `STD-ARC-10`) + Next.js(`qms-web`) · PG `axedp.qms` (G10 품질코드 SSOT) · `STD-UI-10` 적용 |
| AX-EHS | 3014 | 4150 | `ax-ehs-web` | Next.js LTS standalone(`STD-ARC-01`) + Rust 6-Crate(`STD-ARC-10`, 독립 Git `AX-EHS/`) · PG `axedp.ehs` · 이벤트 토큰 `ehs` · 포털 `AX-QMS` 인접 배치 |
| AX-FPnMRP | 3006 | 4140 | (예정) `ax-fpnmrp-web` | Rust · Asprova APS+SCP 벤치마크 · PG `axedp.ppmrp` |
| AX-R&D | 3007 | 4080 | `ax-rnd-web` | PG 전용 DB `axplatform` |
| AX-EIS | 3008 | 4100 | (예정) `ax-eis-web` | Next.js 16 standalone(`AX-EIS/eis-web` 독립 Git, `ADR-026`) + NestJS(`eis-backend`) · PG `axedp.eis` |
| AX-SCM | 3009 | 4090 | (예정) `ax-scm-web` | Rust 2-Crate(`AX-SCM/services`, `STD-ARC-10`) + Next.js(`apps/web`) · PG `axedp.scm` · `STD-UI-10` 적용 |
| AX-ERP | 5184 | 4020, 8000 | `ax-erp-web` | PG `axedp.erp`(:4020) · PG 전용 DB `erp_proto`(:8000) |
| AX-IMP | `3011` (또는 portal 내 `imp.html`) | 4110 | `ax-platform-web` | Rust · 최종 기준 (EDP-SPEC-028) |
| AX-AMP | `3012` (또는 portal 내 `amp.html`) | 4120 | `ax-platform-web` | Rust · 최종 기준 (EDP-SPEC-028) |
| AX-HRP | `3013` (또는 portal 내 `hrp.html`) | 4130 | `ax-platform-web` | Rust · 최종 기준 (EDP-SPEC-028) |
| 플랫폼 공통 | MDM 4010, Archive 4050, Gateway 8080, Keycloak 8081, PostgreSQL 15432 | | | |

신규 모듈은 이 표에 포트와 client ID 를 먼저 등록한 뒤 착수한다. Keycloak client 명명은 `ax-{code}-web` 이며 Authorization Code + PKCE(S256) 공개 클라이언트로 `infra/keycloak/seed-web-sso-clients.sh` 와 realm export 에 함께 반영한다.

## 4. UI 공통 표준

### 4.1 기존 표준 (승계)

| 규칙 ID | 규칙 |
|---|---|
| STD-UI-00 | 화면은 3단 구조를 따른다. GNB 헤더(높이 60px, `#111b3d`), 메뉴 탭바(높이 52px, `#1b2a57`, 활성 `#1976d2`, hover `#233770` 상승 효과), 사이드바 머리글(`#1b2a57`). 브랜드는 `AX-XXX` + `XXX HQ` 배지로 표기한다. |
| STD-UI-00a | 대시보드 룩앤필은 `ax-dashboard.tsx`(KPI 카드 그리드 + 메뉴 그리드)를 단일 원본으로 사용한다. |
| STD-UI-00b | 메인 화면 카드 순서는 기간 업무 시스템, System Management(AX-IMP, AX-AMP), Platform Services 순이다. |
| STD-UI-00c | 한국어 문장 끝에는 콜론을 쓰지 않는다. |

### 4.2 신규 공통 규칙 (2026-11-26)

| 규칙 ID | 규칙 | 기준 모듈 |
|---|---|---|
| STD-UI-01 | **최근 접속 메뉴.** 모든 모듈의 메뉴 탭 아래에 최근 접속한 메뉴를 **최근 5개만** 표시한다. 시스템명과 메뉴명을 함께 보여 주고 모듈 간 공유하며, 모듈 자체의 중복 최근/MDI 가로 탭바는 제거한다. | AX-ERP |
| STD-UI-02 | **AX-EP 가기.** 모든 모듈 헤더 우측에 동일한 `AX-EP` 이동 버튼(집 아이콘 + 텍스트)을 둔다. 포털 자체 화면은 제외한다. | 공통 |
| STD-UI-03 | **탭 폰트.** 메뉴 탭의 폰트 크기와 굵기는 AX-EP 기준 `0.9rem`, `700` 으로 통일한다. | AX-EP |
| STD-UI-04 | **화면 모드.** 라이트·다크 전환 토글 배지는 EIS 의 알약형 토글 디자인과 공식 다크 팔레트(`#0f1117`/`#1a1d27`/`#22263a`/`#2e3352`)로 통일하며, 상단 헤더나 사용자 드롭다운에 중복 노출하지 않고 **사용자 `설정(환경 설정) > 화면 · 알림 · 이력` (`화면 테마`) 내부에만** 단일 배치해 전 모듈이 선택값을 공유한다. | AX-EIS |
| STD-UI-05 | **홈 아이콘.** 메뉴 탭의 홈은 글리프(⌂)나 텍스트가 아니라 집 아이콘 한 가지로 통일한다. | AX-MES |
| STD-UI-06 | **사용자 메뉴.** `AX-EP` 메인 화면을 포함한 모든 모듈 헤더 우측 끝의 사용자 표시(아바타 + 이름 + ▾) 드롭다운은 요약 카드, `내 정보`, `설정`, `로그아웃` 및 글로벌 엔터프라이즈 4대 표준 영역(4.4절)을 전 모듈에 공통 제공한다. 별도 이름 배지나 로그아웃 버튼을 중복 배치하지 않는다. | AX-MES · 공통 |
| STD-UI-07 | **적용 방식.** 모듈은 UI 를 직접 구현하지 않고 공통 스크립트 `ax-common.js` 한 줄을 로드한다. 4.3 훅 규약을 따른다. | 공통 |
| STD-UI-08 | **사이드바 보이기·숨기기 및 폭 조절.** 좌측 사이드바(`<aside>`)가 있는 모든 모듈은 사이드바 머리글(`#1b2a57`) 우측에 AX-ERP 기준 접기·펼치기 토글 버튼(`PanelLeftClose` / `PanelLeftOpen`)과 우측 경계 마우스 드래그 핸들을 제공한다. 드래그 폭이 임계치(`140px`) 미만이면 `56px`(`w-14`)로 자동 닫힘, `140px` 이상(`140~480px`)이면 자동 열림으로 동작하며 사용자가 조정한 폭(`ax_sidebar_w`)과 접힘 상태(`ax_sidebar`)를 쿠키에 저장해 다음에 열거나 다른 모듈로 이동해도 기억한 폭으로 복원한다. | AX-ERP |
| STD-UI-09 | **공지·알람 센터.** 모든 모듈 GNB 헤더 우측 클러스터에 AX-MES 기준 종 아이콘 + 미확인 빨간 배지를 둔다. 클릭 시 전사 공지 등록(`+ 공지 등록`), `전체`·`공지사항`·`업무 알람` 필터, `모두 읽음`, 항목 클릭 상세/이동을 지원하는 드롭다운을 제공한다. 별도 중복 알람 종 버튼을 두지 않는다. | AX-MES |
| STD-UI-10 | **사용자 가이드 3탭.** 모든 모듈은 `사용자 가이드` 한 곳에 `E2E 시나리오`, `Playbook`, `사용설명서` 를 **3개의 탭으로 분리**해 이 순서로 제공한다(AX-ERP 구조). 가이드는 팝업이 아니라 **새 창의 전체 화면**으로 연다. 화면 구성은 AX-CAD 를 벤치마킹한다. 상세는 4.5절. | AX-ERP · AX-CAD |

### 4.3 ax-common.js 적용 규약

1. 포털 정적 서버에서 `http://localhost:3010/ax-common.js` 로 제공하며 원본은 `all-in-one-portal/ax-common.js` 이다. 수정은 IMP 담당만 수행한다.
2. Next.js 는 루트 `layout.tsx` 에서 `next/script`(`afterInteractive`), 그 외 정적 HTML 은 `<script src defer>` 로 로드한다.
3. 헤더 요소는 `<header>` 를 사용한다. 우측 도구 영역에 `data-ax-tools` 속성을 두면 공통 요소가 그 안에 붙고, 현재 활성 메뉴명 추적 정확도를 위해 헤더에 `data-ax-current-menu="<메뉴명>"` 속성을 둘 수 있다.
4. 모듈이 자체 사용자 메뉴를 이미 가지고 있으면 사용자 버튼에 `data-ax-user-btn`, 자체 사이드바 토글 버튼을 가지고 있으면 해당 버튼에 `data-ax-sidebar-btn`, 포털형 커스텀 헤더가 자체 사용자 UI 를 유지할 때는 `data-ax-user-native` 를 둔다.
5. 활성 메뉴 탭 링크·버튼에는 `aria-current="page"`(또는 `.active` 클래스)를 부여하며, 공통 스크립트는 `history.pushState`/`replaceState` 및 `popstate` 이벤트를 감지해 SPA 라우트 전환 시 최근 접속 메뉴 5개를 자동 갱신한다.
6. 모듈 로그인 상태는 `window.AX_USER = { name, email, empNo, dept, title, roles }` 과 `window.AX_LOGOUT = async () => {...}` 로 공통 스크립트에 알린다. 공통 업무 기본값과 환경설정은 `window.AX_DEFAULTS`, `window.AX_PREFS`(및 `AXCommon.getDefaults()`, `AXCommon.getPreferences()`, `AXCommon.formatDate()`, `AXCommon.formatNumber()`, `ax-prefs-change` 이벤트)로 전 모듈에서 읽을 수 있다. 모듈 실시간 업무 알람은 `window.AX_NOTIFICATIONS = [{ id, kind, tag, title, desc, time, url }]` 로 전달 후 `window.AXCommon?.refreshNotifications?.()` 로 갱신한다. 로그아웃은 모듈 세션 정리 후 공통 스크립트가 Keycloak 단일 로그아웃을 이어서 수행한다. `/login` 경로에서는 공통 클러스터와 최근 접속 메뉴 바를 삽입하지 않는다.
7. 공유 상태는 쿠키(`ax_theme`, `ax_recent`, `ax_user`, `ax_user_ext`, `ax_defaults`, `ax_prefs`, `ax_sidebar`, `ax_sidebar_w`, `ax_notice_read`, `ax_notices_custom`)로 저장한다. 쿠키는 포트와 무관하게 localhost 전체에서 공유되며 `ax_sidebar_w` 는 사이드바 열림 폭(`140~480px`, 임계치 `140px` 미만 자동 닫힘)을 기억한다. 운영 도메인 전환 시 쿠키 `domain` 속성을 상위 도메인으로 지정해야 한다.
8. 다크 모드는 전 모듈에서 `html.ax-dark` CSS 변수 및 시맨틱 다크 팔레트 토큰(EIS 기준 `#0f1117` 배경, `#1a1d27` 표면, `#22263a` 보조표면, `#2e3352` 테두리, `#e2e6f0` 텍스트)으로 구현하며 반전 필터(`invert`)를 사용하지 않는다.

### 4.4 사용자 메뉴(`STD-UI-06`) 4대 영역 상세 표준

SAP Fiori Launchpad, Oracle Fusion Cloud, ServiceNow Horizon, Microsoft 365 표준을 통합해 우측 상단 사용자 메뉴를 4대 핵심 영역으로 표준화하며 `ax-common.js` 가 전 모듈에 동일하게 제공한다.

| 대분류 | 메뉴 항목 | 포함 정보 및 동작 | 적용 원칙 |
|---|---|---|---|
| **1. 내 정보 및 계정** | 프로필 요약 카드 · `내 정보` (`프로필`, `계정·권한`) | 성명·사번·소속 부서·직책(HRP SSOT **읽기 전용**), 비상 연락처·별칭·상태 메시지(포털 편집 가능), 할당 Role·모듈 접근권한·회사/플랜트·접속 서버 환경(`DEV`) | 마스터 데이터 편집권한은 HRP 를 SSOT 로 분리해 오변경을 차단한다. |
| **2. 업무 기본값 설정** | `설정` (`업무 기본값`, `결재·위임`) | Variant 프리셋(`HQ_STD` / `PLANT_MES` / `GLOBAL_USD`), 회사코드·플랜트·창고·라인·원가센터·구매조직·통화, 부재중(`Out of Office`) 기간·대리인 위임 | RBAC 기반 동적 제어로 현장 작업자(`MES_OPERATOR`)에게는 회계·구매 항목을 숨기고 플랜트·라인만 노출한다. |
| **3. 시스템 환경 설정** | `설정` (`언어·지역`, `화면·알림·이력`) | 표시 언어·시간대·날짜(YYYY-MM-DD 등)·시간(12h/24h)·숫자 소수점 포맷, 테마(라이트/다크/고대비)·**모듈 열기 방식(`openMode`: 현재 화면 대체 / 새 창으로 열기)**·글꼴 비율·테이블 행 수, 알림 수신 채널·중요도 필터, 단축키(`Ctrl+K`, `Alt+S`, `Esc`), 이력 초기화 | 다국어·엑셀 호환성과 13개 전 모듈의 일관된 창 전환·시인성을 전 모듈 일괄 동기화한다. |
| **4. 지원 및 세션 종료** | `내 정보` (`도움말·진단`) · `로그아웃` | 모듈 정보·규칙집(`AX-IMP`)·IT 헬프데스크 안내, 관리자 전용 역할 시뮬레이션(Impersonate), 전 모듈 SSO 통합 세션 종료 | 공용 단말기(MES/QMS) 오남용 차단 및 운영자 권한 재현·진단을 지원한다. |

- **사용자 정보 표준 스키마(`window.AX_USER`) 및 정적 데모 적용 원칙.** 전 모듈(로컬 앱 및 GitHub Pages 독립 데모 포함)은 `{ name, email, empNo, dept, title, companyCode, plantCode, roles }` 구조로 사용자 정보를 표준화하고, 헤더 우측 끝에는 아바타+성명+`▾` 단일 버튼만 노출한다. 역할 전환(Impersonate·SoD 시뮬레이션)과 화면 테마(`STD-UI-04`)는 헤더에 별도 드롭다운·토글로 중복 배치하지 않고 반드시 표준 사용자 메뉴·설정 모달 내부에 배치한다.

### 4.5 사용자 가이드(`STD-UI-10`) 탭별 표준

| 탭 | 답하는 질문 | 필수 항목 |
|---|---|---|
| E2E 시나리오 | 업무가 처음부터 끝까지 이어지는가 | 사업부·업무 구분, 단계, 기대 결과, 실측 결과, 판정(`통과`·`수정됨`·`미확인`), 해당 화면 이동 |
| Playbook | 현장 질문을 어떤 순서로 풀고 판단하는가 | 아래 Playbook 구성 |
| 사용설명서 | 이 화면은 어떻게 쓰는가 | 목차, 화면별 목적·메뉴 경로·사용법·용어·알아 둘 지식 |

**화면 구성.**

- 업무 화면 헤더의 `사용자 가이드` 버튼이 전용 경로(`/guide` 또는 `guide.html`)를 새 창으로 연다. 대화상자·팝오버로 띄우지 않는다.

**기준 구현.** AX-ERP 를 표준으로 한다. 버튼·화면 구성이 다르면 AX-ERP 에 맞춘다.

**`사용자 가이드` 버튼 명세.**

| 항목 | 값 |
|---|---|
| 위치 | 헤더 우측. `AX-EP` 링크 뒤, 알림 앞. `ax-common.js` 를 쓰는 모듈은 버튼과 `data-ax-tools` 를 같은 묶음에 두고 `.ax-cluster` 를 `display: contents` 로 풀어 `.ax-ep-link` 를 앞 순서로 둔다 |
| 구성 | 펼친 책 아이콘(lucide `book-open`, 14px) + `사용자 가이드` |
| 좁은 화면 | 1280px 미만은 아이콘만 표시. `aria-label="사용자 가이드"` 유지 |
| 모양 | 배경 흰색 10%(hover 20%), 테두리 없음, radius 4px, padding 6px 10px, 12px semibold, 흰 글씨, 간격 4px |
| 툴팁 | `사용자 가이드 (E2E 시나리오 · Playbook · 사용설명서)` |
| 동작 | 업무 창 이름 `ax-<모듈>-main` 지정 후 `ax-<모듈>-guide` 창으로 `#playbook` 을 연다 |

**화면 구현 명세.** React 모듈은 AX-ERP 의 `components/GuideScreen.tsx`·`guide-screen.css` 를 복사해 쓰고 모듈별로는 `brand`·`badge`·`mainName` 과 내용 데이터만 바꾼다. 정적 HTML 모듈은 같은 화면 구성과 값을 따른다.
- `STD-UI-00` 3단을 따른다. GNB 헤더(브랜드 + 공통 도구), 탭바(집 아이콘, `E2E 시나리오`·`Playbook`·`사용설명서`, 우측 `← 메인 화면`), 좌측 목록 + 본문.
- 좌측 목록은 탭에 따라 플레이북·장(진도와 사례 칩), 시나리오, 설명서 목차를 보여준다.
- `← 메인 화면` 은 업무 창에서 연 경우 가이드 창을 닫고 돌아가며, 직접 연 경우 모듈 메인으로 이동한다. 자기 자신이 opener 인 창은 닫지 않는다.
- 해당 화면 이동 버튼은 업무 창(`ax-<모듈>-main`)에서 연다.
- 가독성 기준. 본문 16px 이상, 줄간격 1.75, 보조 글씨 13px 이상, 한글은 단어 중간에서 줄바꿈하지 않는다(`word-break: keep-all`).

**Playbook 구성(AX-CAD 벤치마크).**

- 왼쪽 메뉴에 플레이북 목록과 선택한 플레이북의 장 목록을 두고, 각각 진도를 표시한다.
- 상단 `진도표` 에 장별 사례 번호와 진도율, `처음부터 시작`·`이어서 하기`, `진도 초기화` 를 둔다.
- 장마다 사례를 순서대로 잇는 흐름도를 둔다.
- 사례마다 `준비`(화면 링크, 테스트 데이터, 시작 상태), `따라 하기 체크리스트`(`모두 체크`), `확인 기준`, 접이식 `더 알아보기`(의미·의사결정·현장 착안점)를 둔다.
- 상태는 색만으로 구분하지 않고 기호(○ ◐ ●)와 글자를 함께 쓴다.
- 진도는 로그인 계정에 저장한다. API 는 `GET·PATCH /api/v1/me/playbook-progress`, 테이블은 모듈 스키마의 `playbook_progress` 이며 바뀐 사례만 보낸다.

사례 내용은 모듈의 가이드 데이터 한 곳에서만 관리하고, 검증하지 않은 결과를 `통과` 나 실측값으로 적지 않는다.

## 5. 인증·계정 표준

| 규칙 ID | 규칙 |
|---|---|
| STD-AUTH-01 | **계정 단일화.** 일반 사용자의 로그인 아이디와 비밀번호는 SSO, 개별 모듈 접속, EP 링크 이동에서 모두 같은 Keycloak 계정을 사용한다. 모듈 자체 비밀번호 로그인 화면을 두지 않는다. 개별 모듈 로그인 화면은 Keycloak 로그인으로 이동하는 단일 버튼으로 구성하며 authorization scope 는 `openid email profile ax-claims` 를 필수로 포함한다. |
| STD-AUTH-02 | 계정의 원본(SoR)은 Keycloak 이다. 도메인 DB 에 사용자가 필요하면 Keycloak 의 verified email 로 매핑하는 프로젝션만 둔다 (ERP, R&D 방식). |
| STD-AUTH-03 | SSO 3단계 판정. 상위 역할(`portal-admin`, `portal-master`, `portal-pmo`)은 전체 SSO, 등록 시스템 그룹(`sys-*`)이 2개 이상이면 등록 시스템만 SSO, 그 외는 개별 로그인(같은 Keycloak 계정)으로 처리한다. |
| STD-AUTH-04 | 토큰 수동 입력 방식(Workbench)은 개발 임시 수단이다. 운영 대상 모듈은 PKCE 로그인으로 전환한다. |
| STD-AUTH-05 | 배포 전 임시 통일 계정은 개발 편의용이며 배포 전에 제거하거나 교체한다. 비밀번호는 문서와 저장소에 남기지 않는다. |
| STD-AUTH-06 | 로그아웃은 STD-UI-06 의 사용자 메뉴에서만 제공하고, 모듈 세션 정리 후 Keycloak 단일 로그아웃으로 종료한다. |

## 6. 연계(API·Event) 규칙 요약

1. 모듈 간 연계는 승인된 REST 계약과 CloudEvents 만 사용한다.
2. Event 는 `packages/event-schema` 카탈로그에 먼저 등록하고, 소비자는 Mock 으로 병렬 개발한다.
3. 쓰기 API 는 Idempotency-Key 를 지원하고 Outbox 로 발행한다.
4. 관제·분석 도메인은 원천 데이터를 소유하지 않고 소비와 파생만 한다 (ADR-013).
5. Archive 는 집계하지 않고 보관만 한다 (ADR-024).

## 7. 코딩·협업 규칙 요약 (AGENTS.md 승계)

1. 코딩 전에 가정과 트레이드오프를 밝히고 불확실하면 질문한다.
2. 요구 이상의 기능이나 추상화를 만들지 않는다.
3. 요청과 직결된 곳만 수정한다.
4. 성공 기준을 정하고 검증될 때까지 반복한다.
5. 한국어 문장 끝에는 콜론을 쓰지 않는다.
6. 새 소스 파일 첫 줄에 역할을 한 줄 한국어 주석으로 적는다.
7. 비사소한 작업은 Plan, `checklist.md`, `context-notes.md` 를 먼저 준비한다.
8. 완료 표시 전에 테스트 또는 빌드를 실행한다.
9. 논리 단위가 끝나면 시맨틱 커밋을 한다.
10. 오류는 전체 로그를 읽고 원인을 확정한 뒤 수정한다.

## 8. 신규 모듈 온보딩 체크리스트

- [ ] 3장 레지스트리에 포트, 클라이언트 ID, 스키마, 이벤트 토큰을 등록했다.
- [ ] Keycloak client(PKCE S256)를 seed 스크립트와 realm export 에 반영했다.
- [ ] 루트 레이아웃에 `ax-common.js` 한 줄을 추가했다 (STD-UI-07).
- [ ] 헤더는 `<header>`, 메뉴 탭은 `<nav>` 로 구성하고 홈 탭을 첫 항목에 두었다.
- [ ] `window.AX_USER`, `window.AX_LOGOUT` 훅을 구현했다 (로그인 모듈).
- [ ] 사이드바(`aside`) 머리글 구조와 공지·알람 훅(`window.AX_NOTIFICATIONS`)을 확인하고, 자체 최근 바·알람 종·사용자 표시·로그아웃 버튼을 중복 배치하지 않았다.
- [ ] 로그인 화면은 Keycloak 로그인 버튼 한 개로 구성했다 (STD-AUTH-01).
- [ ] OpenAPI 계약과 CloudEvents 스키마를 먼저 커밋했다.
- [ ] 관통 테스트를 실제 연동으로 수행하고 결과를 기록했다.
- [ ] `ax-postgres` 전용 스키마(또는 전용 DB)를 구성하고 운영 환경에서 SQLite·파일 캐시 의존을 제거했다 (STD-ARC-12).
- [ ] 표준 마스터데이터 SSOT 이벤트 수신 4대 불변식(`company_code=AX`, 이중 키, 멱등, 단조 버전)을 구현하고 `scripts/verify-master-sync.sh` 대사를 통과했다 (STD-ARC-11, STD-ARC-13).
- [ ] 사용자 가이드를 새 창 전체 화면의 `E2E 시나리오`·`Playbook`·`사용설명서` 3탭으로 제공하고 진도 저장 API 를 구현했다 (STD-UI-10).
- [ ] 이 규칙집 9장 준수 현황표에 행을 추가했다.

## 9. 준수 현황 (2026-11-27, 코드 적용 기준)

브라우저 런타임 검증은 서비스 재기동 후 수행해야 하므로 아래 표는 코드 반영 상태이다.

| 모듈 | 01 최근5 | 02 EP가기 | 03 탭폰트 | 04 모드 | 05 홈아이콘 | 06 사용자메뉴 | 08 사이드바 | 09 공지·알람 | AUTH-01 계정단일 |
|---|---|---|---|---|---|---|---|---|---|
| EP 포털 | 적용 | 제외 | 기준 | 적용(토큰 다크) | 기준(집 SVG) | 적용(표준 드롭다운 전환) | 제외(사이드바 없음) | 적용 | SSO (`ax-platform-web`) |
| IMP, AMP, HRP (Codex Rust) | 적용 | 적용 | 적용 | 적용 | 적용 | 적용 | 적용 | 적용 | 연동 개발 중 (`sync-sso-local` 반영) |
| ERP | 적용(MdiTabBar 제거) | 적용 | 적용(플랫 `0.9rem`) | 적용 | 적용(집 SVG) | 적용(중복 제거) | 기준(`PanelLeft`) | 적용(`AX_NOTIFICATIONS`) | SSO (`ax-erp-web`) |
| MES | 적용 | 적용 | 적용(`0.9rem`) | 적용 | 기준(집 SVG) | 적용(공통 4대 사용자 메뉴 통합) | 적용 | 기준(공통 종 센터 통합) | SSO 전용 (`ax-mes-web`) |
| R&D | 적용(`pushState`+메뉴속성) | 적용 | 적용 | 적용 | 적용(집 SVG) | 적용(중복 제거) | 적용 | 적용(중복 제거) | SSO (`ax-rnd-web`) |
| EIS | 적용(`eis-web` Next.js 16) | 적용 | 적용(`0.9rem`) | 기준(다크 팔레트) | 적용(집 SVG) | 적용(`ax-common.js`) | 적용 | 적용 | 미적용(Phase 2 `ax-eis-web` PKCE 예정) |
| PLM, QMS | 적용 | 적용 | 적용(`0.9rem`) | 적용 | 적용(집 SVG) | 적용(QMS·PLM Pages 데모 4대 표준 포함) | 적용 | 적용 | QMS PKCE 완료(`ax-qms-web`) · PLM 예정 |
| WMS (Rust+Next.js 전환) | 적용 | 적용 | 적용(`0.9rem`) | 적용 | 적용(집 SVG) | 적용 | 적용 | 적용 | `AX-WMS/` 독립 Git 6-Crate + `wms-web` standalone P0 스캐폴딩 완료 (`REQ-WMS-02` PKCE 예정) |
| EHS (신규, Rust+Next.js) | 예정 | 예정 | 예정 | 예정 | 예정 | 예정 | 예정 | 예정 | 신규 온보딩 착수 (`ax-ehs-web` PKCE · `REQ-EHS-01`/`02` 반영) |
| CRM (Rust) | 적용(`pushState`+`data-ax-current-menu`) | 적용 | 적용(`0.9rem`) | 적용(설정 전용) | 적용(집 SVG) | 적용(공통 사용자 메뉴) | 적용(공통 토글) | 적용(`AX_NOTIFICATIONS`, 로그인 후 확인은 T5) | SSO (`ax-crm-web`, PKCE) — Keycloak 클라이언트·`crm:*` 10역할·범위 클레임 반영(2026-12-12), T5 관통 검증 대기 |
| AX-PM | 예정 | 예정 | 예정 | 예정 | 예정 | 예정 | 예정 | 예정 | 온보딩 중 (SSO·`ax-common.js` 추가 예정) |
| FPnMRP, SCM | 적용(실존 라우트 링크) | 적용 | 적용(`0.9rem`) | 적용 | 적용(집 SVG) | 적용 | 적용 | 적용 | 미적용(무인증) |

미적용 항목은 STD-AUTH-04 에 따라 PKCE 로그인 전환 과제로 관리한다.

## 10. 개정 이력

| 버전 | 일자 | 변경 | 사유 |
|---|---|---|---|
| v1.0 | 2026-11-26 | 최초 제정. 기존 ADR·AGENTS·포털 표준 승계 + STD-UI-01~07, STD-AUTH-01~06 신설 | 전체 모듈 공통 항목 표준화와 신규 모듈 개발 규칙집 일원화 |
| v1.1 | 2026-11-27 | 3장 포트 정정(`IMP 4110`, `AMP 4120`, `HRP 4130`), EIS 시맨틱 다크 팔레트 전환, `pushState`/`data-ax-current-menu`/`/login` 비간섭 규약 추가, SSO 스코프(`openid email profile ax-claims`) 및 9장 준수 현황 갱신 | EDP-SPEC-028 포트 충돌 해소, 반전 필터 결함 제거, R&D·MES SSO 접속 오류 해결 |
| v1.5 | 2026-12-07 | 4.4절 사용자 정보 표준 스키마(`window.AX_USER`) 및 정적 데모 적용 원칙 명문화, 9장 QMS·PLM 준수 현황 갱신 | GitHub Pages 독립 데모(QMS·PLM)와 로컬 앱 간 `STD-UI-06` 사용자 정보·역할 전환·테마 표준 일원화 |
| v1.4 | 2026-12-02 | 3장 레지스트리에 AX-PM(기술특허 게이트, Web `3005`, `ax-pm-web`, 스키마 `pm`, 포털 순서 R&D↔PLM 사이) 등록, 9장 준수 현황에 AX-PM 온보딩 행 추가 | AX-PM 신규 모듈 온보딩 착수 |
| v1.5 | 2026-12-12 | STD-ARC-11 신설(회사코드 표준값 `AX`), STD-ARC-10 적용 대상에 AX-CRM(Rust) 추가, 3장 CRM 행 갱신(`ax-crm-web`, Rust 정적 서빙, 스키마 `crm`), 9장 CRM 행 분리, `ax-common.js` 로그아웃 `id_token_hint` 전달 | CRM-STD-REQ-001, CRM-EP-REQ-003 |
| v1.3 | 2026-11-27 | `STD-UI-06` 사용자 메뉴(`AX-EP` 포털 포함 전 모듈 상시 노출 + 4대 핵심 영역, 4.4절) 및 `STD-UI-04` 화면 모드 토글 배지의 사용자 `환경 설정 > 화면 테마` 단일 일원화, 모듈 열기 방식(`openMode`) 공통 구현 및 `AX-MES` 공통 메뉴 통합 | 글로벌 엔터프라이즈 4대 표준(SAP Fiori·Oracle Fusion·ServiceNow·Microsoft 365) 반영, 중복 UI 제거 및 AX-EP 13개 모듈 창 열기 일원화 |
| v1.6 | 2026-12-14 | `STD-ARC-01` 예외 기준 반영(`ADR-026`: Mother 관리 모듈 정적 HTML/JS 허용, `EHS`·`EIS` Next.js 필수), `STD-ARC-11` 개정(MDM 조직 SSOT), `STD-ARC-12` 신설(전사 PostgreSQL 단일화·운영 SQLite/파일캐시 금지), `STD-ARC-13` 신설(영역별 마스터데이터 SSOT 및 소비자 4대 불변식·`verify-master-sync.sh` 판정), 3장 DB/스키마 레지스트리 및 8장 온보딩 체크리스트 보강 | 전 모듈 표준 마스터데이터 구축·PG 단일화(PASS 59/0) 및 프론트엔드 선별 전환 기준(`ADR-026`) 반영 |
| v1.7 | 2026-12-14 | `STD-ARC-10` Rust 적용 대상에 `AX-EHS`·`AX-WMS` 등재, 3장 레지스트리에 `AX-EHS`(`3014`/`4150`/`axedp.ehs`/`ax-ehs-web`) 신규 등록 및 `AX-WMS`(Rust 6-Crate+Next.js standalone, 독립 Git)·`AX-EIS`(Next.js 16 standalone, 독립 Git) 갱신, 9장 준수 현황 분리·갱신 | `REQ-EHS-01`, `REQ-WMS-01`, `ADR-026`, `ADR-027` 확정 반영 |
| v1.8 | 2027-01-01 | `STD-UI-10` 사용자 가이드 3탭(E2E 시나리오·Playbook·사용설명서)과 4.5절, 온보딩 체크 항목 신설 | AX-ERP 가이드 구조와 AX-CAD 플레이북 화면을 전 모듈 공통 규칙으로 승계 |
| v1.9 | 2027-01-01 | `STD-UI-10`·4.5절 개정. 사용자 가이드를 새 창 전체 화면으로 열고 화면 구성·가독성 기준을 추가 | AX-CRM 시안 승인 |
| v2.0 | 2027-01-01 | `STD-UI-10`·4.5절 개정. AX-ERP 를 기준 구현으로 지정하고 `사용자 가이드` 버튼 명세(위치·아이콘·모양·동작)를 추가 | AX-ERP |
| v2.1 | 2027-01-02 | `STD-ARC-10` 적용 대상에 `AX-SCM`·`AX-QMS` 추가(`AX-SCM/services`, `AX-QMS/services` Rust Multi-Crate 전환), 전 12개 Web 모듈 `STD-UI-10 v2.0`(`/guide` 3탭 + Playbook 진행 저장 API) 적용 완료 | 전사 통합 점검 및 Rust/STD-UI-10 2-트랙 전환 완료 |
