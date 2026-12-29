# P68 MES Shipment ID 선행 연결

ERP는 버전이 확인된 MDM CUSTOMER 역할을 고객 증거로 출하지시 이벤트에 담는다. MES mTLS 응답의 라인별 Shipment ID, 실제 ERP 라인·고객·품목·회사·창고·단위·수량을 같은 트랜잭션에서 확인하여 불변 연결 테이블과 MES 전달 마커를 저장한다. 연결 전 또는 고객 역할 회수 후 FIFO LOT 예약은 409로 닫힌다. 예약 및 outbox는 기존처럼 한 트랜잭션이며 예약 증거에 MES Shipment ID를 포함한다.

과거 고객 이벤트에 버전/역할 근거가 없으면 연결하지 않는다. 출하지시·예약 원문 및 기존 출고/재고/청구 경로는 변경하지 않는다. MES의 수신 ACK는 Shipment 연결 증거일 뿐 WMS 창고 UUID, LOT별 HOLD 게이트, 물리 출고나 회계 승인이 아니다.
