# Wave 1 ERP-WMS Order-to-Cash E2E 증적

## 실행 정보

- 실행일시. 2026-07-21 21:30 KST.
- 환경. 공통 PostgreSQL의 `erp`, `wms` 스키마와 ERP 4020, WMS 4030 개발 HTTP Relay.
- 실행 명령. `./wave1-erp-smoke.sh`.
- 결과. PASS 26, FAIL 0.

## 실제 관통 경로

1. WMS Warehouse·Location·MDM Item Projection과 판매재고 100 EA를 준비했다.
2. ERP 고객과 10 EA 수주를 생성하고 확정했다.
3. ERP Transactional Outbox가 출하지시 Event를 WMS 내부 Endpoint로 전달했다.
4. WMS가 OutboundOrder를 생성하고 재고 10 EA를 할당·Picking·Goods Issue 처리했다.
5. WMS Transactional Outbox가 Goods Issue Event를 ERP로 전달했다.
6. ERP가 수주를 `ISSUED`로 전이하고 Billing Due를 생성했다.
7. 동일 Goods Issue Event를 재전송해 Billing Due가 1건으로 유지되는지 확인했다.
8. Invoice 10000, Billing Due `BILLED`, AR 1건, 매출인식 1건을 확인했다.
9. WMS 잔여재고가 90 EA인지 확인했다.

## 상관 식별자

| 항목 | 값 |
|---|---|
| Sales Order | `019f84a7-d3d7-7309-bec8-a17e5ca4121b` |
| Shipment Instruction | `019f84a7-d41f-762a-a05c-c2ac60b61d92` |
| WMS OutboundOrder | `019f84a7-d7a8-7453-a119-e54d20fdfffc` |
| WMS Goods Issue Event | `019f84a7-da31-75d7-bbca-b76a00e101c6` |
| Invoice | `019f84a7-e048-73dd-8b23-21af67b62eb3` |

## 회귀 검증

- ERP Prisma schema validate 통과.
- ERP TypeScript typecheck 통과.
- ERP Nest build 통과.
- WMS Prisma schema validate 통과.
- WMS TypeScript typecheck 통과.
- WMS Nest build 통과.
- WMS Node test 23개 통과, 실패 0개.

## 다음 Gate

ADR-020에 따라 다음 최우선 기능은 Wave 2의 `MES 생산실적 발행 → PP/MRP 멱등 소비 → 계획 대비 실적 롤업`이다. MES 작업 트리의 기존 변경 소유권과 Wave 2 전용 계획을 Claude Planner가 확정한 뒤 구현한다.
