# All-in-One SSO 컨텍스트 노트

## 2026-07-31 결정

- 사용자 요청은 All-in-One 한 번 로그인 뒤 ERP와 R&D의 추가 계정 확인 제거다.
- 포털 3010, ERP 5183, R&D 3007은 서로 다른 오리진이다. `localStorage`와 `sessionStorage` 토큰 공유는 사용할 수 없고 사용해서도 안 된다.
- Keycloak은 현재 중지 상태로 확인됐다. 구현과 정적 검증을 먼저 수행하고 실제 인수는 Keycloak과 두 API 재기동 후 진행한다.
- 현재 ERP와 R&D API는 자체 JWT를 사용한다. 기존 사용자 테이블을 새 계정 SoR로 사용하지 않으며, Keycloak에서 검증된 email이 기존 활성 사용자와 일치하는 경우에만 하위 호환 도메인 세션을 발급한다.

## 2026-07-31 구현

- `seed-web-sso-clients.sh`는 `ax-platform-web`, `ax-erp-web`, `ax-rnd-web`을 공개 클라이언트와 PKCE S256으로 등록한다. Direct grant와 implicit flow는 비활성화한다.
- All-in-One은 `prompt=login`으로 사람 인증을 시작한다. ERP와 R&D는 `prompt=none`으로 Keycloak 세션만 확인한다. 세션이 없으면 각 앱은 All-in-One으로 돌아가는 안내만 보인다.
- 통합 사용자 시드는 `AX_PORTAL_SSO_EMAIL`과 `AX_PORTAL_SSO_PASSWORD`가 런타임에만 제공된 경우 실행된다. 계정 값은 저장소에 기록하지 않는다.
- 현재 dev realm에는 `ax-claims`만 등록돼 있어 웹 코드 흐름도 이 scope를 요청한다. 이 scope에 필요한 표준 식별 claim `sub`와 `email`을 웹 클라이언트에 직접 매핑한다.
- All-in-One은 로그인 완료 표시만 담당하고 access token을 보관하지 않는다. ERP와 R&D가 각각 PKCE code를 access token으로 교환해 자신의 API에 1회 전달하므로 서로 다른 포트 간 토큰 공유가 없다.

## 2026-07-31 런타임 검증

- Keycloak 8081에서 세 공개 클라이언트를 실제 등록하고 통합 개발 계정을 런타임으로만 시드했다. 세 클라이언트의 standard flow는 활성이고 direct grant와 implicit flow는 비활성임을 재확인했다.
- All-in-One은 Keycloak 재인증 뒤 `AX Platform SSO 로그인됨` 상태를 실제 표시했다. ERP는 같은 Keycloak 브라우저 세션으로 대시보드가 열렸다.
- Browser Use 제어 환경은 Keycloak token endpoint의 cross-origin `fetch`를 차단했다. Keycloak은 3010, 5183, 3007 origin 모두에 CORS 허용 헤더를 반환했으며 R&D는 자격 입력 없이 authorization code를 수신하는 지점까지 확인했다. 일반 로컬 브라우저의 token exchange는 별도 수동 확인이 남아 있다.
