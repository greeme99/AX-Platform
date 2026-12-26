# AX-Platform

AX-Platform은 Enterprise Digital OS(`AX-EP`)의 중앙 인프라, 인증(Keycloak), 공통 기준정보(MDM), 통합 포털(All-in-One Portal) 및 플랫폼 코어 서비스를 제공하는 허브 저장소다.

## 주요 구성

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
