# AX-ERP Wave 1 Order-to-Cash 런타임 Gate 계획

## 목표

ADR-020 승인 이후의 현재 공통 개발환경에서 ERP 수주 확정부터 WMS 출고, ERP Billing Due, Invoice, AR과 매출인식까지 실제 HTTP·PostgreSQL 런타임으로 다시 관통시켜 Wave 1 종료 증적을 만든다.

## 범위

1. `ax-postgres`와 ERP 스키마를 기존 멱등 브링업 스크립트로 준비한다.
2. ERP 4020과 WMS 4030을 승인된 개발 HTTP Relay 계약으로 연결한다.
3. 수주 10 EA, 전량출고, 동일 Goods Issue 재전송, Invoice 10000, AR·매출인식을 검증한다.
4. 기존 제품 계약과 도메인 소유권은 변경하지 않고 실행 자동화 결함만 최소 수정한다.

## 완료 조건

- ERP와 WMS Health가 응답한다.
- 실제 WMS OutboundOrder·할당·Picking·Goods Issue를 거쳐 ERP 수주가 `ISSUED`가 된다.
- 동일 Goods Issue Event가 중복 반영되지 않는다.
- Billing Due `BILLED`, Invoice 10000, AR `OPEN`, 매출인식 10000이 확인된다.
- 관련 타입체크·테스트·빌드가 통과하고 실행 증적이 기록된다.
