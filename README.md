# AX-Platform

AX-Platform은 Enterprise Digital OS(`AX-EP`)의 중앙 인프라, 인증(Keycloak), 공통 기준정보(MDM), 통합 포털(All-in-One Portal) 및 플랫폼 코어 서비스를 제공하는 허브 저장소다.

## 주요 구성

### P01 SMT 파일럿 MES–QMS 합성 계약

QMS는 승인된 품목별 검사규격의 ID와 개정을 검사 Lot 생성 시 고정한다. `MES`/`PRODUCTION_RESULT` 원천 검사 요청은 QMS 검사원 권한과 서명 검증된 전용 MES OIDC 클라이언트(`QMS_MES_CLIENT_AZP`, 운영 값 명시 필요)를 요구하며, 생산실적 ID, 작업지시 ID, LOT ID 및 명시적 승인 규격 ID를 요구한다. 동일 생산실적 ID와 동일 요청의 재전송은 같은 QMS 검사 Lot ID를 반환하고, 내용이 바뀌면 409로 거부한다. 긴급 규격 철회는 QMS 승인자만 수행하며 진행 중 검사의 측정·완료를 차단한다. 검사 원본과 규격 스냅샷은 보존된다. 합성 HTTP E2E는 `platform/apps/qms/tests/e2e/api-e2e.mjs`에 있다.

완료 이벤트는 QMS가 저장한 MES 생산실적·WO·LOT 참조와 승인 규격 ID·개정을 additive 필드로 포함한다. 기존 이벤트 ID와 outbox 트랜잭션은 유지한다. 합성 MES 수신기는 이 증거를 불변 inbox에 보존하되, 판정을 재고·포장·출하 가능 수량으로 자동 변환하지 않는다. 운영 릴레이·서비스 인증 배치, MDM↔PLM 매핑 원천, 철회 후 재판정 및 실운영 게이트는 별도 연결·검증이 필요하다.

| 영역 | 경로 | 포트 / 비고 |
|---|---|---|
| All-in-One Portal | `platform/apps/all-in-one-portal` | `:3010` (통합 포털, `ax-common.js`, `dev-standards.md`) |
| Platform Core API | `platform/apps/{mdm,erp,plm,archive,qms}` | `:4010` MDM, `:4020` ERP, `:4040` PLM, `:4050` Archive, `:4070` QMS |
| Platform Web | `platform/apps/{plm-web,qms-web}` | `:3001` PLM, `:3004` QMS |
| Mother Rust Services | `services/{ax-imp,ax-amp,ax-hrp}` | `:4110` IMP, `:4120` AMP, `:4130` HRP |
| Infra & Seeds | `platform/infra/` | Docker Compose(`ax-postgres :15432`, `ax-redis :16379`, `ax-keycloak :8081`), Keycloak 시드, Golden Master 시드 |

> `AX-WMS`(`:4030`/`:3002`)와 `AX-CRM`(`:4060`/`:3003`)은 독립 Rust 저장소로 이관되었으며 `platform/apps/{wms,crm}`는 레거시 참조용으로 유지된다.

## 인프라 및 시드 실행

```bash
# 중앙 DB/Redis/Keycloak 기동
docker compose -f platform/infra/docker-compose.yml up -d

# Keycloak 웹 SSO 클라이언트 및 역할 프로비저닝
bash platform/infra/keycloak/seed-web-sso-clients.sh

# Golden Master(중형 E2E 샘플) 적재
SEED_FILE=platform/infra/seeds/e2e-golden-master/e2e-sample-master.json \
  bash platform/infra/seeds/e2e-golden-master/seed-golden-master.sh
```

## 표준 기준

- 기준 아키텍처와 표준은 `AX-EP-STD-001` 및 `Project_document/06_Platform_Standard_ADR_v1.md`를 따른다.
- 공통 UI와 개발 표준 규칙집 원본은 `platform/apps/all-in-one-portal/dev-standards.md`에서 관리한다.
