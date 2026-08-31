# Enterprise Portal E2E — 시스템 연계 구성 & 기동 계통 설계 (2026-07-31)

## Executive Summary

Enterprise Portal(단일 SSO 진입) 아래 9개 업무 시스템이 **동기 REST(Gateway·Keycloak)** 와
**비동기 CloudEvents(Outbox→Archive)** 두 경로로 연결돼 Design-to-Serve E2E 프로세스를 완성한다.
서버 기동은 이 프로세스 순서와 동일한 6개 티어로 계층화하고, 각 티어를 앞 티어의 **헬스게이트**
통과 후에만 올려 상류 이벤트 생산자가 하류 소비자보다 먼저 준비되도록 한다.

---

## 1. 연계 아키텍처 (3계층)

| 계층 | 구성요소 | 역할 |
|---|---|---|
| Experience | All-in-One Portal(:3010), Keycloak(:8081) | 단일 진입·SSO. 1회 로그인 후 각 시스템 무입력 진입(openid+azp 검증) |
| Business Systems | PLM·SCM·PP/MRP·MES·QMS·WMS·ERP·CRM·R&D | 도메인 SoR. 프로세스 단계별 실행 |
| Platform Backbone | MDM(:4010)·Event Archive/Outbox(:4050)·API Gateway·PostgreSQL(:5432) | 마스터·이벤트·라우팅·정본 데이터 |

연계 방식은 두 가지다. **동기**는 사용자·조회 트래픽으로 Gateway가 `/api/v1/<domain>/`을
각 서비스로 라우팅하고 Keycloak 토큰을 검증한다. **비동기**는 도메인 간 상태 전파로, 각 시스템이
Outbox에 CloudEvents를 적재하면 Archive 백본을 통해 구독 시스템이 소비한다(SoR 간 결합도 최소화).

---

## 2. E2E 프로세스 ↔ 이벤트 카탈로그

프로세스 스파인은 **Design → Plan → Source·Make → Deliver → Cash → Serve**. 실제
`packages/event-schema`의 CloudEvents 타입 기준이다.

| # | 단계 | 생산자 → 소비자 | CloudEvents 타입 | 의미 |
|---|---|---|---|---|
| 1 | Design | PLM → MDM·MES | `com.ax.plm.revision.released.v1` | 설계 Revision 확정 → BOM/작업표준 반영 |
| 1 | Master | MDM → 전 시스템 | `com.ax.mdm.item.created/updated/deactivated.v1`, `partner.created/updated.v1`, `bom.released.v1` | 품목·거래처·BOM 마스터 fan-out |
| 2 | Plan | SCM → PP/MRP | `com.ax.scm.sop.approved.v1` | S&OP 확정 → 생산계획 입력 |
| 2 | Plan | PP/MRP → MES | `com.ax.ppmrp.mps.updated.v1` | MPS 갱신 → 현장 작업지시 근거 |
| 3 | Make | MES → PP/MRP | 생산실적(Plan-to-Produce 롤업) | 계획-실적 대비 |
| 3 | Quality | MES → QMS → MES/WMS | `com.ax.qms.inspection.completed.v1`, `nonconformance.raised.v1`, `disposition.decided.v1`, `capa.opened/completed.v1` | 검사·부적합·CAPA·처리결정 |
| 4 | Deliver | ERP → WMS | `com.ax.erp.*` (shipment instruction) | 수주 확정 → 출하지시 실행 |
| 4 | Deliver | WMS → ERP·SCM | `com.ax.wms.stock.adjusted.v1` | 재고 조정 → 원장·수급 반영 |
| 5 | Cash | ERP → EIS | `com.ax.erp.invoice.issued.v1` | 송장 발행 → 경영정보 |
| 6 | Serve | ERP ↔ CRM | `com.ax.erp.customer.updated.v1`, `com.ax.crm.lead.qualified.v1`, `opportunity.won.v1`, `interaction.recorded.v1` | 고객 마스터·영업기회·서비스 |

> Order-to-Cash 진입점은 ERP 수주(CONFIRMED). Design-to-Release는 PLM Revision, Plan-to-Produce는
> SCM S&OP가 기점이다. 세 흐름이 MDM 마스터와 Archive 백본 위에서 하나의 E2E로 합류한다.

---

## 3. 기동 계통 (프로세스 순서 = 기동 순서)

| 티어 | 대상 | 헬스게이트(통과 조건) |
|---|---|---|
| 0 인프라 | PostgreSQL :5432 → Keycloak :8081 → Gateway → `seed-web-sso-clients` | `pg_isready` · `/realms/ax-enterprise` 200 · `verify-openid-scope.sh` A=403·B=200 |
| 1 마스터·백본 | MDM :4010, Event Archive/Outbox :4050 | `/health/ready` · 마스터 시드 완료 · Outbox 소비 준비 |
| 2 설계 | PLM :4040, R&D(api :4080·web :3007) | `plm.revision.released` 발행 확인(wave3 E2E) |
| 3 계획 | SCM :4090 → PP/MRP :3006 | `scm.sop.approved` → PP/MRP 소비 · MPS 생성(wave2 E2E) |
| 4 소싱·생산·품질 | ERP :4020, WMS :4030, MES :4000, QMS :4070 | wave1 ERP↔WMS 출하 E2E · `mes.result`→PP/MRP 롤업 · `qms.inspection.completed` |
| 5 고객·프런트 | CRM :4060, 업무 Web 9종, All-in-One Portal :3010 | 포털 1회 로그인 → ERP·R&D 무입력 진입 · 카드 링크 전 시스템 도달 |

원칙: **각 티어는 앞 티어의 헬스게이트 통과 후 기동한다.** 상류 이벤트 생산자(PLM·SCM·PP/MRP)를
하류 소비자(MES·QMS·WMS)보다 먼저 올려, 첫 이벤트가 유실 없이 소비되게 한다.
**종료는 역순(5→0).** 정본 Postgres와 Keycloak을 마지막에 내린다.

기존 자산과의 매핑: 티어 0~1은 `infra/keycloak` compose + `wave-mdm-run.sh`·`wave-archive-run.sh`,
티어 3~4는 `wave1-erp-*`·`wave2-*`·`wave3-*` 스크립트가 이미 각 구간의 준비·스모크·E2E를 담당한다.
본 계통도는 그 wave들을 프로세스 순서로 정렬한 상위 오케스트레이션이다.

---

## 4. 거버넌스 포인트

- **결합도.** 도메인 간 상태 전파는 전부 비동기 CloudEvents로. 동기 호출은 조회·SSO에 한정해
  장애 전파를 차단한다.
- **정합성.** MDM이 마스터 SoR. 각 시스템은 마스터를 복제·참조만 하고 갱신은 이벤트로 수신한다.
- **보안 게이트.** 티어 0의 `seed-web-sso-clients` + `verify-openid-scope`를 기동 파이프라인의
  필수 관문으로 둔다(P0-1·P0-2 회귀 차단).
- **관측.** 각 티어 게이트는 `/health/ready`와 wave 스모크로 판정하고 실패 시 다음 티어를 막는다.

## 5. Next Steps

1. 티어 순서를 단일 오케스트레이터(`compose` profiles 또는 `wave-all-up.sh`)로 묶고 게이트를 exit code로 강제.
2. Archive 백본의 구독 등록 현황을 이벤트 카탈로그(§2)와 대조해 누락 구독 점검.
3. 종료 스크립트(역순 5→0)와 상태 재기동 시 Outbox 재처리 정책 문서화.
