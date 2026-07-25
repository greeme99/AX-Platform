# apps/erp 컨텍스트 노트

## 2026-07-18 ERP Core 착수 — 수주 벌티컬 V1

- **범위.** ERP Core P1 = 거래처·원장(FI/MM/SD) + 주문관리(OMS→ERP 흡수, ADR-015). 착수 벌티컬은 수주 lifecycle. baseline은 ERP v2 세트(12 문서). 상세 계획 Project_document/12_ERP_Core_착수_v1.md.
- **인프라.** apps/mdm 패턴 재사용 — AxJwtGuard(erp 역할), Transactional Outbox(EventPublisher.enqueue in tx + OutboxRelay), RFC9457, Idempotency, 채번(code_rules). 공통 파일 복사 후 도메인 결합 지점만 조정(source /domains/erp, RBAC erp:operator+, 채번 entity 일반화).
- **도메인.** Customer(ERP 소유 고객 마스터 — 신용·등급·결제조건, 기본 식별은 MDM 거래처 참조 mdmPartnerId, ADR-007) + SalesOrder(Header·Line). 등록(DRAFT)·확정(→CONFIRMED)·취소(DRAFT만).
- **확정 발행.** 확정 트랜잭션에서 `sales-order.confirmed.v1`과 `shipment-instruction.issued.v1`을 원자 Outbox 적재(ADR-016). 출하지시는 WMS가 구독. 취소는 DRAFT만 직접(`sales-order.cancelled.v1`), 확정 후 취소는 보상 흐름 V2.
- **Event.** event-schema v0.4.0에 erp-events 6종 등록(sales-order confirmed/cancelled, shipment-instruction issued/cancelled, purchase-order issued/changed). 총 23종.
- **검증.** prisma validate + tsc --strict --noEmit 통과(격리 env, 인증·Outbox·erp-events 포함). DDL 001_erp_init.sql(5테이블 + 채번 시드).
- **[후속]** V2 부분출하·Back Order·order-promise(ATP/CTP), MM(구매)·FI(Billing/Invoice/AR), WMS goods-issue 소비→Billing Due, Order-to-Cash Contract Test. 런타임은 DB·Keycloak 기동 후. 거래처 SoR 전환(MDM Partner↔ERP Customer) 정합.

## 2026-07-18 ERP Core V2 — 이행 루프 (Order-to-Cash 폐루프)

- **출하지시 영속화.** 확정 트랜잭션에서 `ShipmentInstruction`+lines를 ERP 원본으로 생성(fulfillment 모듈, ADR-016). Event의 `lineId`를 SI 라인 id와 동일하게 발행해 WMS goods-issue의 `refId`로 역상관.
- **goods-issue 멱등 소비.** `GoodsIssueConsumer` — Inbox(`inbox_events`, Event id PK)로 중복 차단, `refId`(=shipmentInstructionLineId)로 SI 라인·SO 라인 `issuedQty` 증가, SI 상태(PARTIALLY_ISSUED/COMPLETED)·SO 상태(PARTIALLY_ISSUED/ISSUED) 재계산. Back Order 잔량 = quantity − issuedQty. 내부 엔드포인트 `POST /api/v1/internal/events/wms-goods-issue`(@Public, Idempotency-Key 면제 — Inbox로 멱등).
- **계약 변경(가산).** `wms-events` GoodsIssuePayload에 optional `refType`/`refId` 추가(하위호환). WMS context.md의 "[Platform Team 확인] 중앙 WMS Event v1 선택 필드 확장 방식" 미결에 대한 답 — optional 필드 가산 확장. **Codex/WMS와 동기화 필요**(WMS 출고 시 refType/refId 채워 발행).
- **DDL.** 002_erp_fulfillment.sql — shipment_instructions·lines·inbox_events + sales_orders status CHECK 확장.
- **검증.** event-schema tsc + erp prisma validate + tsc --strict 통과(격리 env). event-schema는 v0.4.0 유지(가산 optional 필드).
- **[후속]** order-promise(ATP/CTP), 부분 출하지시(잔량만 지시)·확정 후 취소 보상, FI(Billing Due on goods-issue)·Order-to-Cash Contract Test. 런타임은 DB 기동 후.

## 2026-07-18 ERP Core V3 — FI Billing (Order-to-Cash → 청구)

- **Billing Due.** goods-issue 소비 트랜잭션에서 출고 라인 기준 `BillingDue`(amount = qty × SO 라인 unitPrice, PENDING)를 원자 생성(proposal §2.5). 출고완료와 청구근거가 동시 확정.
- **Invoice 발행.** `BillingService.issueInvoice(salesOrderId)` — PENDING Billing Due를 수주 라인별 집계해 `Invoice`+lines 생성, Due를 BILLED로 전환, `com.ax.erp.invoice.issued.v1` 발행(Outbox). API `POST /api/v1/invoices {salesOrderId}`.
- **Event.** erp-events에 invoice.issued 추가(총 24종). event-schema v0.4.0 유지(가산).
- **DDL.** 003_erp_billing.sql — billing_dues·invoices·invoice_lines + INVOICE 채번.
- **검증.** event-schema tsc + erp prisma validate/generate + tsc --strict 통과(격리 env).
- **[후속]** AR·매출인식·Credit Memo(FI 확장), Credit·ATP(order-promise), Order-to-Cash Contract Test. 런타임은 DB 기동 후. 이로써 수주→출하지시→출고→청구 폐루프가 코드로 완결(런타임 검증만 남음).

## 2026-07-18 ERP Core V4 — order-promise(ATP Port) + AR/매출인식 + 브링업 런북

- **order-promise.** AvailabilityPort(ATP/CTP) + 스텁 어댑터(전량 약속). confirm이 약속 수량으로 출하지시(부족분 Back Order). 실 어댑터(WMS 재고 Snapshot + PP/MRP 생산가능)로 교체 가능한 Port seam.
- **AR·매출인식.** Invoice 발행 tx에서 `ArEntry`(OPEN, 만기 +30d 기본) + `RevenueRecognition`(전액) 생성. DDL 004.
- **런북.** Project_document/13 — docker-compose(pg)+keycloak, DDL 적용, 서비스 기동, Order-to-Cash Contract Test(curl 시퀀스 = 수주→확정→goods-issue 모의→상태→Invoice)와 기대치. 런타임은 사용자 환경 실행(샌드박스 불가).
- **검증.** erp prisma validate/generate + tsc --strict 통과(33 소스). event-schema 24종 유지.
- **[후속]** ATP 실 어댑터, AR 수금/Credit Memo, paymentTerm 기반 만기, 실브로커 연결, 런타임 실행. 이로써 ERP Core P1 벌티컬(V1~V4)이 코드 완결 — 남은 건 런타임 브링업·Contract Test 실행.

## 2026-07-21 Wave 1 공식 재검증 착수

- WMS의 2026-07-18 G3-4 증적에는 실제 ERP↔WMS O2C 폐루프와 Invoice·AR 통과가 기록돼 있지만, 2026-07-19 승인된 ADR-020은 런타임 관통 0건으로 판정해 기준선이 충돌한다.
- 상위 ADR을 임의로 변경하지 않고 현재 공통 개발환경에서 동일 체인을 재실행해 ADR 승인 이후의 Wave 1 종료 증적을 만든다.
- 신규 ERP 종축 기능은 추가하지 않는다. ERP 4020·WMS 4030 양방향 HTTP Relay, 수주 10 EA, 멱등 재전송, Invoice 10000, AR·매출인식만 고정 단언한다.

## 2026-07-21 Wave 1 공식 재검증 완료

- `wave1-erp-smoke.sh`를 WMS Event 직접 모의 방식에서 실제 ERP→WMS→ERP HTTP Relay 방식으로 교체했다. 공개 쓰기 API에는 `Idempotency-Key`를 적용했다.
- 한 워크스페이스의 ERP와 WMS가 동일 `@prisma/client` 생성 위치를 공유하므로 개발 감시 모드 동시 기동 시 모델이 덮어써지는 문제가 확인됐다. 각 앱의 Prisma Client를 생성한 직후 빌드하고 감시 없는 프로세스로 순차 기동해 런타임 모듈을 격리했다. 제품 코드와 플랫폼 패키지는 변경하지 않았다.
- 실제 체인은 고객·수주 10 EA → 출하지시 → WMS OutboundOrder → 할당 → Picking → Goods Issue → ERP Billing Due → Invoice 10000 → AR → 매출인식 순으로 관통했다.
- WMS Goods Issue Event `019f84a7-da31-75d7-bbca-b76a00e101c6`을 동일 id로 재전송한 뒤에도 ERP Billing Due가 1건으로 유지돼 Inbox 멱등성을 확인했다.
- 실행 결과는 PASS 26, FAIL 0이다. ERP Prisma validate·typecheck·build와 WMS Prisma validate·typecheck·build·23개 테스트도 모두 통과했다.
- ADR-020의 다음 순서는 Wave 2 MES·PP/MRP 수렴이다. 최소 기능은 MES 생산실적 `com.ax.mes.production-result.recorded.v1` Transactional Outbox 발행과 PP/MRP의 Inbox 멱등 소비·계획 대비 실적 롤업이다.
- AX-MES 작업 트리는 다수의 소유자 불명 변경이 있고 기존 `task-plan.md`는 Wave 2가 아닌 레거시 MES 기능 확장 계획이다. AX-PP_MRP `results/task-plan.md`도 비어 있으므로 코드 착수 전에 Claude Planner가 Wave 2 범위와 기존 변경 소유권을 확정해야 한다.
