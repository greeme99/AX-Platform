# 독립 업무 시스템 헤더 컨텍스트 노트

## 2026-07-31

- 사용자 기준 화면은 MES의 2단 헤더다. 상단은 시스템 브랜드와 검색·사용자 영역, 하단은 시스템 내부 업무 메뉴다.
- All-in-One 랜딩의 시스템 링크는 유지한다. 링크를 연 뒤 보이는 개별 포털 셸만 독립화한다.
- 현재 PLM, WMS, CRM, QMS, PP/MRP, R&D는 AX Platform 또는 교차 시스템 메뉴를 헤더에 직접 표시한다. ERP와 SCM은 전용 셸을 유지하되 MES식 상단 구조가 부족하다.
- PLM 3001, WMS 3002, CRM 3003, QMS 3004, PP/MRP 3006은 기존 개발 서버가 이전 번들을 제공해 해당 포털만 재기동했다. 새 화면에서 각각 시스템명과 내부 업무 메뉴를 확인했다.
- ERP 5183은 로그인 후 `ERP Portal`과 `ERP 업무 메뉴`가 표시되는 것을 확인했다. R&D는 Python 정적 서버 대신 실제 Next 앱을 3007로 기동하고 All-in-One 링크를 `/login`으로 연결해 `R&D Portal`과 내부 메뉴가 로그인 화면부터 표시되게 했다.
- SCM 8502는 Streamlit 응답을 확인했다. In-app Browser는 Streamlit JavaScript 초기화 전용 셸만 반환해 DOM 시각 검증은 할 수 없었으며, Python 문법 검증으로 변경을 확인했다.
