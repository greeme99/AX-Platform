# QMS API E2E (실 DB · OIDC 모드)

`node --test tests/*.test.mjs` 단위 테스트와 별개로, 실제 PostgreSQL과 OIDC 검증 경로를 통과하는 API E2E다. Keycloak 없이도 돌릴 수 있도록 RS256 서명 토큰과 JWKS를 내주는 개발 전용 Mock Keycloak을 함께 둔다. 실 Keycloak이 있으면 Mock 대신 그것을 쓴다(`/__token` 대신 direct grant 토큰 필요).

```bash
# 1. PostgreSQL 준비 후 스키마 적용
DATABASE_URL=postgresql://USER:PW@localhost:5432/qms npx prisma db push --skip-generate

# 2. Mock Keycloak(8081)
node tests/e2e/mock-keycloak.mjs

# 3. QMS API(4070, OIDC 모드)
pnpm --filter @ax/qms build
DATABASE_URL=... AUTH_MODE=oidc OIDC_ISSUER=http://localhost:8081/realms/ax-enterprise OIDC_ALLOWED_AZP=ax-qms-web,ax-qms-api node dist/main.js
# DATABASE_URL에 connection_limit·pool_timeout이 없으면 API가 10·30초를 붙인다(DEC-QMS-WEB-040). 운영은 DB max_connections ÷ API 인스턴스 수 이하로 connection_limit을 명시하고, 느린 DB는 pool_timeout을 늘린다(P2024 방지).

# 4. E2E
node tests/e2e/api-e2e.mjs
# 문서관리. API와 같은 DOCUMENT_STORAGE_DIR를 주면 저장 파일 변조 감지까지 확인한다.
DOCUMENT_STORAGE_DIR=... node tests/e2e/document-e2e.mjs
# P1 불량 코드·NCR 첨부·분석·일괄 NCR (DOCUMENT_STORAGE_DIR를 주면 첨부 변조 409까지)
DOCUMENT_STORAGE_DIR=... node tests/e2e/defect-e2e.mjs
# P2 실시간 SPC
node tests/e2e/spc-e2e.mjs
node tests/e2e/sampling-e2e.mjs
# P4 계측기·교정·MSA
node tests/e2e/metrology-e2e.mjs
# P4b 설비·지그·치공구(보전·수명)
node tests/e2e/p4b-e2e.mjs
# P5 현장 작업자 화면(작업장·작업표준)
node tests/e2e/kiosk-e2e.mjs
# P6 고객 불만·8D·SCAR·협력사 평가표
node tests/e2e/p6-e2e.mjs
# P7 내부감사·지적·통합 조치
node tests/e2e/p7-e2e.mjs
# P8 양산 전 품질계획(PFMEA·관리계획·초도품 검사). PLM 제품 검증을 타므로 Mock PLM 연계 API(4071)에서 실행한다. 타사 확인용으로 Mock Keycloak /__token?company= 를 쓴다.
QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/p8-e2e.mjs
# P9 AI-assistant. 활성 API(4071, ASSISTANT_PROVIDER=mock 추가 기동)와 비활성 API(4070, 미설정)를 함께 쓴다. codex 실호출은 하지 않는다.
QMS_API=http://127.0.0.1:4071/api/v1 QMS_API_OFF=http://127.0.0.1:4070/api/v1 node tests/e2e/p9-e2e.mjs
# P12 제품 신뢰성 보증(시험 계획 승인·결과·NCR 연계·주기·Pareto). PLM 제품 검증을 타므로 Mock PLM 연계 API(4071)에서 실행한다. 불량 코드·타사 확인은 같은 Mock Keycloak을 쓴다.
QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/p12-e2e.mjs
# 4M 변경관리(DEC-QMS-WEB-044). 제품·PLM ECR/ECO 조회를 타므로 Mock PLM 연계 API(4071)에서 실행한다(Mock PLM `/engineering-changes`).
QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/change-e2e.mjs
# 품질비용 COPQ(DEC-QMS-WEB-045). 제품 단가가 PLM 제품 조회를 타므로 4071. 월 마감은 되돌릴 수 없어 실행마다 과거 임의 월(1000~1999년)을 쓴다.
QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/copq-e2e.mjs

# APQP·PPAP(DEC-QMS-WEB-046). 제품 확인이 PLM 조회를 타므로 4071. PFMEA·관리계획·FAI 충족 여부는 DB 상태에 따라 분기한다.
QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/apqp-e2e.mjs
# AI 초안·해석(DEC-QMS-WEB-047). P9와 같이 활성(4071, mock)·비활성(4070) API를 함께 쓴다. 카탈로그 없는 회사(422) 확인에 임의 회사 토큰을 쓴다.
QMS_API=http://127.0.0.1:4071/api/v1 QMS_API_OFF=http://127.0.0.1:4070/api/v1 node tests/e2e/assistant-ai-e2e.mjs
# 협력사 마스터·ASL(DEC-QMS-WEB-049 1단계). 4071.
QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/supplier-e2e.mjs
# 협력사 포털 기반(DEC-QMS-WEB-049-3). Mock Keycloak이 포털 realm(ax-partners)을 함께 제공하고, API에 OIDC_PORTAL_ISSUER=http://localhost:8081/realms/ax-partners가 설정돼야 한다(4071).
QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/portal-e2e.mjs
# 협력사 포털 SCAR 응답·증빙 업로드(DEC-QMS-WEB-049-4). 위와 같은 환경(4071).
QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/portal-scar-e2e.mjs
# 협력사 포털 평가표·공지(DEC-QMS-WEB-049-5). 수입검사 Lot에 PLM 제품이 필요해 4071.
QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/portal-notice-e2e.mjs
# 협력사 알림(DEC-QMS-WEB-049-6). Mock SMTP(node tests/e2e/mock-smtp.mjs, 4025/4026)와, API에 SMTP_HOST=127.0.0.1 SMTP_PORT=4025 SMTP_FROM=qms@ax.example.test PORTAL_MAIL_POLL_MS=1000 PORTAL_MAIL_BACKOFF_MS=1000 PORTAL_CERT_SCAN_MS=2000 환경이 필요하다(4071).
QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/portal-message-e2e.mjs
# 협력사 감사 SQA(DEC-QMS-WEB-049-7). 계획→점검표→지적→SCAR 전환→종결·직무분리.
QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/sqa-e2e.mjs
# 협력사 PPAP 제출 접수(DEC-QMS-WEB-049-8). 포털 초안→파일·N/A→제출→사내 결정(반려 시 초안 복귀)·내려받기.
QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/portal-ppap-e2e.mjs
# DEC-031/032 열람 범위·사용자명·PLM 제품 연계. Mock PLM(4041)과 PLM 연계를 켠 API(4071)가 따로 필요하다.
node tests/e2e/mock-plm.mjs
PORT=4071 PLM_API_BASE_URL=http://127.0.0.1:4041/api/v1 PLM_TOKEN_URL=http://127.0.0.1:4041/token PLM_CLIENT_ID=svc-qms-plm PLM_CLIENT_SECRET=mock-plm-secret PLM_SITE_IDS="1000=SITE-1000-A" <3번과 같은 환경> node dist/main.js
node tests/e2e/reference-e2e.mjs
```

Mock PLM은 AX-PLM 실제 계약 모양(`/parts/{id}`, `/parts/{id}/revisions`, `/revisions/{id}`, `/search?q&object_type=PartMaster`, `site_id`, Revision `state`)을 따른다(DEC-QP-001). ECR/ECO는 AX-PLM 도메인 계약 `EngineeringChange`(camelCase, 목록 배열) 모양으로 `/engineering-changes`, `/engineering-changes/{id}`를 준다(DEC-QMS-WEB-044). `PLM_SITE_IDS`는 `회사코드=site_id,site_id;…` 형식이며, 회사에 배정된 사업장의 part만 참조된다.

reference-e2e 범위. P6 조회의 검사원 403·조회자 200, actors 디렉터리(같은 회사·형식 400·101개 400), PLM 제품 검증(없음·타 사업장·사업장 없음·리비전 전부 Obsolete 422, 리비전 없는 신규 part 허용, 다른 제품 리비전·Obsolete 리비전 422, Superseded 허용), 조회 프록시(상태 RELEASED·NO_REVISION·OBSOLETE, 사업장 필터·타 사업장 404, 검색어 2자), PLM 장애 시 쓰기 503·캐시 표시 유지·검색 503. PLM_* 미설정 API(4070)는 제품 검증을 건너뛴다(개발 전용).

문서관리 E2E 범위. 제정·개정, 파일 없는 제출·허용 외 확장자 422, 버전 불일치 409, 한글 파일명 보존, 작성·검토·승인·발효 서명과 본문 SHA-256 결속, 다중 역할 사용자의 자기 검토·승인 403, 현장 역할의 발효본 한정 노출(그 외 404), 개정 발효 시 이전 발효본 SUPERSEDED, 저장 파일 변조 409, 폐지 후 현장 비노출.

defect-e2e 범위. 카탈로그 CRUD·중복 409·예약 코드, 코드 선택 NCR, 첨부 업로드·동일 파일 재업로드·viewer 403·변조 409, Pareto·추세 집계, 일괄 NCR 원자성, 수량·Lot 참조 검증.

spc-e2e 범위. SPC 설정 검증, I-MR 이상점 신호와 TREND NCR 멱등, X̄-R 부분군 GATE 409와 확인 후 완료, 확인 권한·버전·재확인, 신호 필터, 계량형·계수형 관리도 값.

sampling-e2e 범위. ISO 2859-1 계획 미리보기, 샘플링 설정 400, 수량 없는 Lot 422, 완료 수량 검증 422, Ac 판정, 보통→까다로운 자동 전환, 전환 전 생성 Lot 미반영, 수월한 수동 전환 통제(403·422·409), 검사 중지 Lot 생성 409와 까다로운 재개, 검사 주기.

metrology-e2e 범위. 계측기 등록 권한 403·코드 400·중복 409, 미교정·만료·불합격·사용중지 계측기 측정 422, gaugeRequired 특성의 계측기 누락 422, 미래 교정·만료일 역전·주기 초과 만료일·현재 유효 교정보다 이른 새 기록 422, null 필드 400, 상태 변경 사유 필수·버전 409, 불합격 교정 영향 범위(측정 수·Lot)와 재교정 후 보존, 교정 정정 계보(원기록 보존·불합격→합격 자기 정정 403·순서 앞지르기 422·재정정 409·타 계측기 422), 정정 측정의 계측기 승계, Type 1 Cg·표본 부족·공차 0 400, Gage R&R AIAG 예제 %GRR 27.86·ndc 4·불균형 422, 폐기 계측기 종단.

p4b-e2e 범위. 계측기 교정 주기 누락 422·잘못된 구분 400, 구분 필터, 보전 주기 없는 생산설비의 무교정 측정 허용과 보전 등록 422, 미점검·보전 만료 측정 422, 미래·현재 유효 보전보다 이른 새 보전 기록 422, 만료일 = 점검일 + 주기, 사용 한도 도달 후 422와 차단 시도 미집계, 한도 상향 후 재사용, 보전 불량 즉시 차단·불량에 만료일 422, 불량→양호 자기 정정 403·타 엔지니어 정정·재정정 409, 계측기 필수 특성에 지그 422, 지그 교정 등록·교정 주기 PATCH 422, 한도 < 사용 횟수 422, 설비 승계 정정 미집계, 보전 정정 순서 앞지르기 422, 보전 만료일 상한 422, 폐기 설비 측정·보전 422.

검증 범위(api-e2e). azp 허용 목록, 검사기준 SoD 3-actor, 역할 403, 자동 판정·NCR 자동 생성, Idempotency 재전송·충돌, 추적 연결 기록·자기참조·중복·순환·무효화, 역추적·순추적과 노드별 검사·NCR, 깊이 상한·truncated, 부품 200종 역추적 응답 시간.

Mock Keycloak은 `/__token?user=`로 비밀번호 없이 토큰을 발급하므로 개발·검증 PC에서만 실행한다.

# P10 알림(Slack·Telegram). 외부 발송 없이 Mock 수신기(4051)로만 검증한다(H-05). API(4071)는 NOTIFY_* 를 Mock으로 두고 짧은 폴링·백오프로 기동한다.
node tests/e2e/mock-notify.mjs
NOTIFY_SLACK_WEBHOOK_URL=http://127.0.0.1:4051/slack NOTIFY_TELEGRAM_BOT_TOKEN=tg-secret-token-123 NOTIFY_TELEGRAM_CHAT_ID=chat-1 NOTIFY_TELEGRAM_API_BASE=http://127.0.0.1:4051 NOTIFY_POLL_MS=1000 NOTIFY_BACKOFF_BASE_MS=500 NOTIFY_DIGEST_HOUR=0 <4071 기존 환경> node dist/main.js
QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/p10-e2e.mjs
# 운영 env: NOTIFY_SLACK_WEBHOOK_URL, NOTIFY_TELEGRAM_BOT_TOKEN+NOTIFY_TELEGRAM_CHAT_ID, NOTIFY_EVENTS(기본 Outbox 5종), NOTIFY_POLL_MS(30000), NOTIFY_DIGEST_HOUR(8), NOTIFY_BACKOFF_BASE_MS(60000), QMS_WEB_BASE_URL(http://localhost:3004). 채널 미설정이면 비활성.

# P11 BI 뷰·롤 권한 시험. API 불필요, DATABASE_URL(qms 소유자)만 필요. 시험용 비밀번호는 스크립트가 무작위 생성해 bi/apply-bi.mjs에 env로만 넘기고, 매핑 없는 시험 롤 qms_ro_zz는 끝에 DROP한다. 접속 지연이 커서 수 분 걸릴 수 있다.
DATABASE_URL="postgresql://<소유자>:<비밀번호>@127.0.0.1:55432/qms?connect_timeout=30&pool_timeout=90" node tests/e2e/p11-bi-e2e.mjs
# 운영 적용: bi/README.md(QMS_BI_ROLES, QMS_BI_PASSWORD_<회사>). 대시보드 질의는 AX-QMS/domains/core/g2-web/bi-dashboards.md.

## customer-e2e (DEC-QMS-WEB-050-1)
고객 마스터·SLA. API 4071: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/customer-e2e.mjs`

## customer-portal-e2e (DEC-QMS-WEB-050-2)
고객 포털 불만 접수·첨부. API 4071: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/customer-portal-e2e.mjs`

## customer-inquiry-e2e (DEC-QMS-WEB-050-4)
고객 추가 정보 요청·회신. API 4071: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/customer-inquiry-e2e.mjs`

## customer-closure-e2e (DEC-QMS-WEB-050-5)
고객 종결 확인·만족도·재오픈. API 4071: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/customer-closure-e2e.mjs`

## customer-sla-e2e (DEC-QMS-WEB-050-6)
고객 불만 SLA 알림(스캔·멱등·메일 대기열). API 4071: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/customer-sla-e2e.mjs`

## training-session-e2e (DEC-QMS-WEB-051-1)
교육 회차·배정·출석·취소(정원 동시성). 전제: sub-qms.inspector·approver·reviewer가 사용자 디렉터리에 있어야 함. API 4071: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/training-session-e2e.mjs`

## training-exam-e2e (DEC-QMS-WEB-051-2)
교육 시험 정의·채점·재응시 상한·동시 응시. 전제: sub-qms.inspector·approver가 사용자 디렉터리에 있어야 함. API 4071: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/training-exam-e2e.mjs`

## training-matrix-e2e (DEC-QMS-WEB-051-3)
역량 매트릭스(배정자·요약·상태 필터·응시 대기). 전제: sub-qms.inspector·approver·reviewer가 사용자 디렉터리에 있어야 함. API 4071: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/training-matrix-e2e.mjs`

## training-alert-e2e (DEC-QMS-WEB-051-4)
교육 만료·미이수 알림(임박·만료·중복 방지·수신함 권한). 전제: sub-qms.inspector·approver·reviewer가 사용자 디렉터리에 있어야 함. API 4071: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/training-alert-e2e.mjs`

## internal-audit-plan-e2e (DEC-QMS-WEB-052-1)
내부감사 계획·일정(자기 부서 감사 금지·감사원 교체·취소). 전제: sub-qms.reviewer·approver가 사용자 디렉터리에 있어야 함. API 4071: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/internal-audit-plan-e2e.mjs`

## maintenance-plan-e2e (DEC-QMS-WEB-053-2)
설비 보전 예방보전 계획·작업지시(발행 동시성·시작·완료·취소·폐기 연쇄). 전제 없음(설비를 스스로 만든다). API 4071: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/maintenance-plan-e2e.mjs`

## maintenance-breakdown-e2e (DEC-QMS-WEB-053-3)
설비 보전 고장 보전(접수·설비 정지 연동·수리·검증·다운타임·NCR/CAPA 참조·취소). 전제 없음(설비·NCR·CAPA를 스스로 만든다). API 4071: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/maintenance-breakdown-e2e.mjs`

## maintenance-kpi-e2e (DEC-QMS-WEB-053-4)
설비 보전 KPI(MTBF·MTTR·가동률, 기간 검증·권한). 전제 없음(설비·고장을 스스로 만든다). API 4071: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/maintenance-kpi-e2e.mjs`

## pfmea-risk-e2e (DEC-QMS-WEB-054-1)
PFMEA 위험 조회(RPN·심각도 우선·임계값·관리계획 연결 집계). Mock PLM 연계 API(4071)에서 실행: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/pfmea-risk-e2e.mjs`

## pfmea-action-e2e (DEC-QMS-WEB-054-2)
PFMEA 조치 추적(등록 검증·완료 재평가·동시 완료·취소·위험 조회 반영). Mock PLM 연계 API(4071)에서 실행: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/pfmea-action-e2e.mjs`

## pfmea-feedback-e2e (DEC-QMS-WEB-054-3)
PFMEA 불량·NCR 피드백(연결 검증·중복·권한, NCR 단위 집계·재검토 제안). Mock PLM 연계 API(4071)에서 실행: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/pfmea-feedback-e2e.mjs`

## reliability-field-e2e (DEC-QMS-WEB-055-1)
현장 고장 기록(제품·참조 검증, 미래 시각 422, 권한, 목록 필터). Mock PLM 연계 API(4071)에서 실행: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/reliability-field-e2e.mjs`

## notification-subscription-e2e (DEC-QMS-WEB-056-1)
알림 구독(본인 구독 저장·검증·권한, 구독 모드 필터 SKIPPED·다른 구독자 활성화). p10-e2e와 같은 환경(Mock 수신기·짧은 폴링)에서 실행, 회사 2000만 구독 모드로 만든다: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/notification-subscription-e2e.mjs`

## notification-escalation-e2e (DEC-QMS-WEB-056-2)
알림 에스컬레이션(기한 초과 CAPA 조치의 단계별 1회 통지·중복 0·구독 없는 회사 제외). p10-e2e와 같은 환경(Mock 수신기·짧은 폴링)에서 실행, 회사 3000만 에스컬레이션을 켠다: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/notification-escalation-e2e.mjs`. 구독 E2E는 실행마다 새 회사 코드를 쓴다.

## notification-events-e2e (DEC-QMS-WEB-056-3)
알림 신규 이벤트(설비 고장 접수·협력사 인증서 임박/만료, 옵트인·중복 0). p10-e2e와 같은 환경에서 실행, 실행마다 새 회사 코드: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/notification-events-e2e.mjs`

## notification-history-e2e (DEC-QMS-WEB-056-4)
알림 이력(일일 요약 필터·건수·기간, 발송 요약, 검증·권한·회사 격리). p10-e2e와 같은 환경(NOTIFY_DIGEST_HOUR=0 포함)에서 실행, 실행마다 새 회사 코드: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/notification-history-e2e.mjs`

## kpi-dashboard-e2e (DEC-QMS-WEB-057-1)
통합 KPI 대시보드(검사 FPY·필터·기간 검증·권한·회사 격리·CAPA 집계). 검사 단계는 회사 1000의 PLM 제품과 실행마다 고유한 작업장 코드를 쓴다: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/kpi-dashboard-e2e.mjs`

## kpi-trend-e2e (DEC-QMS-WEB-057-2)
KPI 추이(주·월 구간 시계열, 직전 기간 대비 증감, 검증·권한·격리). 검사 단계는 회사 1000의 PLM 제품과 실행마다 고유한 작업장 코드를 쓴다: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/kpi-trend-e2e.mjs`

## kpi-export-e2e (DEC-QMS-WEB-057-3)
KPI CSV 내보내기(헤더·BOM·행·열 폭·검증·권한). 새 회사 코드라 데이터 없이 동작한다: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/kpi-export-e2e.mjs`

## kpi-report-e2e (DEC-QMS-WEB-057-4)
저장 KPI 리포트(저장·검증·권한·수동 실행·CSV·보관·정기 발행·알림). 정기 발행·알림은 p10-e2e와 같은 환경(Mock 수신기·짧은 폴링, NOTIFY_DIGEST_HOUR=0)이 필요하다: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/kpi-report-e2e.mjs`

## integration-inbound-e2e (DEC-QMS-WEB-058-1)
MES·ERP 수신(정규화·멱등·검증·권한·실패 보관·재처리). Lot 수신은 회사 1000의 PLM 제품을 쓰고 불량 수신은 새 회사 코드를 쓴다: `QMS_API=http://127.0.0.1:4071/api/v1 node tests/e2e/integration-inbound-e2e.mjs`
