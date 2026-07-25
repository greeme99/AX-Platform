# AX-Platform P0 체크리스트

기준 문서. Project_document/05_통합개발계획서 v1.2 (시나리오 B, §5.3 로드맵)

## Sprint 0 (P0 착수)

- [x] AX-Platform 폴더 골격 생성
- [x] Platform Standard v1 ADR 세트 초안 작성 (06 문서)
- [x] 서브에이전트 표준 프롬프트 템플릿 작성 (agents-standard/)
- [x] EA Board(사용자) ADR 검토·승인 → Status를 Approved로 변경 (2026-07-17)
- [x] 에이전트 온보딩 게이트 하니스 확립 (agents-standard/onboarding-gate.md — 10종·8/10·스코어카드·§8 패치). 조합별 실시는 각 에이전트 투입 시점 [운영]

## P0 잔여 (ADR 승인 후)

- [x] 모노레포 골격 구축 (platform/ — packages 5종, JSON·타입체크 검증 통과)
- [x] 11개 시스템 agents/ CLAUDE.md에 표준 적용 (루트 .agent-templates 주입 + MES/EIS/ERP/R&D 커스텀 파일 append)
- [x] MDM 모델 설계 (07 문서 Draft — Data Governance Council 승인 대기)
- [x] MDM API OpenAPI 3.1 명세 (검증 통과 — 전사 API Standard 상세화의 첫 적용 사례)
- [x] Event Catalog 초기화 (mdm Event 6종 등록·타입체크 통과)
- [x] IAM/SSO 설계 (08 문서 Draft + packages/auth 계약 타입 — 타입체크 통과)
- [x] Design System v1 (토큰 SSOT + Tailwind preset + Badge·Button·Card·KpiCard — 타입체크 통과)
- [x] MES 수렴 PoC 계획 수립 (09 문서 Draft — WP1~4, 성공기준 5종)

## P1 준비 (MDM 구현)

- [x] mdm 스키마 DDL 마이그레이션 (001_mdm_init.sql — 19 stmt 파싱 검증)
- [~] MES PoC WP2~4 — WP2 코드 완료(E2E 대기), WP3 Gateway 설정 제공(`infra/gateway`), WP4 실적 Event 등록(event-schema v0.3.0). 런타임 게이트(E2E·스모크·발행)는 DB·dev 서버 기동 후 [후속]. 상세 09 문서 §8
- [x] MDM NestJS 서비스 구현 (apps/mdm — Item·Partner·BOM + 채번·Idempotency·Event·RFC9457. prisma validate + tsc --strict 통과. 런타임 E2E는 DB 기동 후 [후속])
- [x] PP_MRP 매핑 PoC (§5.2 1단계, 06 ADR-009 반영) — 스키마·마이그레이션·대사 로직 완료. 실데이터 대사 실행은 DB 기동 후 [후속]
  - [x] 품목 `mdmItemId` 컬럼 + `code` 대사 로직 (`src/lib/mdm-reconcile.ts` — tsc strict + 런타임 5케이스 통과. vitest는 리눅스 네이티브 바이너리 미스매치로 미실행)
  - [x] 발주속성을 ERP 소유 caretaker로 재정의 (스키마 주석 — 신규 생성·변경 중단 준비. PP_MRP는 item_purchase_ext 없이 Item에 직접 보유)
  - [x] 공정 매핑 컬럼 — `ProductionLine.mesWorkCenterCode`, `Facility.mesMachineCode`, `Site.companyCode` + 마이그레이션 `20260718000000_mdm_mapping_poc`

## P1 ERP Core (착수 2026-07-18)
- [x] ERP Core 착수 문서 (12_ERP_Core_착수 — v2 baseline·Platform Standard 정합성·모듈·로드맵)
- [x] ERP Event 계약 등록 (event-schema v0.4.0 — erp 6종, 총 23종)
- [x] apps/erp 스캐폴드 + 수주 벌티컬 V1 (Customer·SalesOrder 등록·확정·취소 + 출하지시 발행. prisma validate + tsc strict 통과)
- [x] V2 이행 루프 (출하지시 영속화 + WMS goods-issue 멱등 소비 → issuedQty·Back Order·상태. prisma validate + tsc 통과)
- [x] V3 FI Billing (goods-issue→Billing Due→Invoice 발행 + invoice.issued. prisma validate + tsc 통과)
- [x] V4 order-promise(ATP Port+스텁)·AR/매출인식 (prisma validate + tsc 통과)
- [x] Order-to-Cash 브링업·Contract Test 런북 (13 문서 — 사용자 환경 실행 대상)
- [ ] [후속] ATP 실어댑터·AR 수금·실브로커·런타임 브링업 실행
