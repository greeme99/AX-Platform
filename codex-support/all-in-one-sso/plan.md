# All-in-One SSO 구현 계획

## 목표

All-in-One 포털에서 Keycloak 로그인 세션을 만든 뒤 ERP와 R&D가 추가 비밀번호 입력 없이 해당 세션을 이용해 열리게 한다.

## 설계 결정

- 기준선 문서 08을 따라 단일 `ax-enterprise` Realm과 Authorization Code + PKCE를 사용한다.
- 포트가 다른 브라우저 오리진 사이에 토큰을 전달하지 않는다. 포털과 각 웹 앱은 각자 PKCE 콜백을 수행하고 Keycloak의 브라우저 세션만 공유한다.
- ERP와 R&D API는 Keycloak `userinfo` 엔드포인트로 받은 access token을 검증한 뒤, 이미 존재하는 동일 이메일 사용자에게만 기존 도메인 세션을 발급한다.
- 기존 사용자 비밀번호 로그인 API는 호환성을 위해 유지하되, 두 웹 로그인 화면은 All-in-One SSO 진입만 제공한다.
- Keycloak 공개 클라이언트는 별도 멱등 시드로 등록한다. 클라이언트 secret과 사용자 비밀번호는 저장하거나 문서화하지 않는다.

## 실행 순서

1. Keycloak 공개 웹 클라이언트와 redirect URI를 시드한다. 검증은 세 클라이언트 설정 조회다.
2. All-in-One 포털에 PKCE 로그인 시작과 콜백 처리를 추가한다. 검증은 로그인 상태 표시와 URL 정리다.
3. ERP와 R&D에 silent SSO 콜백 및 API 토큰 교환을 추가한다. 검증은 기존 사용자 매핑과 미인증 사용자 거부다.
4. 빌드와 ERP API 테스트를 실행하고, Keycloak 기동 후 실제 브라우저 흐름을 점검한다.
