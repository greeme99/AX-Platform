# AX Platform 모노레포

Enterprise Digital Platform의 공통 기반 (ADR-003 Approved, 2026-07-17).

- packages/design-system — 공통 UI (ADR-001)
- packages/auth — OIDC SSO·RBAC (ADR-006)
- packages/api-client — API 표준 클라이언트 (ADR-004)
- packages/event-schema — CloudEvents Event Catalog (ADR-005)
- packages/config — Configuration 외부화 (ADR-003)
- apps/ — 도메인 서비스 편입 위치 (P1~P3)

도메인 팀의 packages 직접 수정 금지. 변경은 플랫폼 팀 백로그로 요청한다.
