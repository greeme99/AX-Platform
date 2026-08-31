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

## 2026-07-31 보안 리뷰 반영

리뷰에서 확인된 사실과 결정이다.

- **P0-1 (기능 결함).** 세 웹 클라이언트가 `scope=ax-claims`만 요청했다. Keycloak 26의 userinfo는
  토큰에 `openid` scope가 없으면 `insufficient_scope`(403)를 반환하므로, ERP·R&D의 토큰 교환이
  전부 실패했을 가능성이 높다. 이전 런타임 검증에서 "Browser Use 환경의 CORS 차단"으로 결론 낸
  구간이 정확히 이 미검증 seam이다. `openid ax-claims`로 수정했고, 실제 재현 확인은 미완료로 남긴다.
- **P0-1 (부작용).** 시드가 `defaultClientScopes`를 `["ax-claims"]`로 덮어써 `basic`/`profile`/
  `email`/`roles`/`web-origins`/`acr`가 제거됐다. 병합 방식으로 바꿨다.
- **P0-2 (confused deputy).** userinfo만으로는 Realm 내 어떤 클라이언트의 토큰이든 ERP·R&D 도메인
  세션으로 교환됐다. userinfo 응답에는 `azp`가 없으므로 access token 자체를 JWKS로 로컬 검증한다.
  ERP는 `app/oidc.py`(PyJWT[crypto]), R&D는 `oidc-verifier.ts`(Node 표준 crypto, 신규 의존성 없음).
  검증 항목은 서명(RS256)·iss·exp·nbf·azp·openid scope다. `aud`는 공개 클라이언트에서 관례적으로
  `account`가 되므로 검증하지 않고 `azp`로 대체한다. JWKS는 TTL 5분 캐시, 모르는 kid는 1회 강제 갱신.
- **P0-3.** R&D `POST /api/v1/auth/register`에 가드가 없어 누구나 계정을 만들고 password 로그인으로
  SSO 게이트를 우회할 수 있었다. `JwtAuthGuard + RolesGuard('ADMIN')`을 걸었다. password login 자체는
  Keycloak 장애 시 비상 통로로 유지하되 비활성 계정은 거부한다(사용자 결정).
- **P1-4.** `hasSsoError()`가 `login_required`만 처리해 다른 error 코드에서 무한 리다이렉트가 났다.
  모든 `error`를 실패로 보고, 탭 단위 1회 시도 가드(sessionStorage)를 넣었다. 로그아웃 시 가드를 푼다.
- **P1-5.** ERP `app_user`에 활성 플래그가 없어 퇴사자 차단이 행 삭제뿐이었다. 마이그레이션 0010으로
  `is_active`를 추가했다. 스키마 파일은 수정하지 않는다 — 0001이 실행 시점에 읽으므로 중복 컬럼 오류가 난다.
- **P1-6.** 포털이 `prompt=login`을 써서 방문마다 비밀번호를 다시 받았고("한 번만 입력"과 상충),
  code를 교환하지 않고 문구만 바꿔 로그인 상태 표시가 사실과 무관했다. `prompt=none` 우선 →
  실패 시 버튼으로 대화형 인증, 콜백에서는 실제 토큰 교환 + userinfo 조회로 상태를 검증한다.
- **P1-8.** `redirect_uri`가 `window.location.href` 기반이라 fragment가 남았다. RFC 6749 §3.1.2 위반이라
  hash를 제거했다.

### 검증 결과

- ERP `pytest` 155건 통과. SSO 엔드포인트 7건 + JWKS 검증 8건(실제 RSA 키로 서명·azp·scope·만료·발급자 거부).
- R&D auth jest 15건 통과. `AX-R&D` 경로의 `&` 때문에 jest 리졸버가 로컬에서 실패하므로
  `&`가 없는 경로로 복사해 실행했다 — 기존 환경 이슈이며 이번 변경과 무관하다.

## 2026-07-31 전사 대시보드 룩앤필 통일

- SSOT는 `platform/packages/design-system/src/components/Dashboard.tsx` 하나다.
- 9개 시스템이 저장소·빌드 스택(Tailwind v3 preset / v4 CSS-first, Next.js / Vite)이 갈려 있어
  npm 링크로 묶을 수 없다. `platform/sync-dashboard-ui.sh`가 각 앱의
  `components/ax-dashboard.tsx`로 사본을 배포하고 `--check`로 드리프트를 검사한다.
- 이식성을 위해 공용 컴포넌트는 Tailwind v3/v4 공통 기본 유틸리티와 인라인 SVG만 쓴다.
  `bg-status-*` 같은 preset 의존 클래스를 쓰면 axPreset이 없는 앱에서 색이 사라지므로 금지한다.
  상태색은 토큰과 같은 값의 기본 팔레트로 표현한다(green-500 #22C55E / amber-500 #F59E0B / red-500 #EF4444).
- SCM 웹은 Tailwind가 없어 v4를 추가했다(`postcss.config.mjs`, `globals.css`의 `@import "tailwindcss"`).
  기존 커스텀 CSS 클래스는 그대로 유지한다.
- MES 포털도 직접 그리던 카드를 공용 컴포넌트로 교체해 기준 화면이 사본과 갈라지지 않게 했다.

## 2026-07-31 P0-1 라이브 재현 확정

Keycloak 26.0.5를 실제로 기동해(포터블 JDK 17, realm=ax-enterprise, ax-claims scope + email 매퍼 동일)
scope 유무에 따른 userinfo 응답을 실측했다.

- A. scope="ax-claims"        → access_token.scope="email profile ax-claims" (openid 없음) → userinfo HTTP 403
- B. scope="openid ax-claims" → access_token.scope="openid email profile ax-claims"        → userinfo HTTP 200 (email 반환)

openid가 없는 토큰은 userinfo가 insufficient_scope(403)로 거부한다. ERP login_with_sso와
R&D loginWithSso는 모두 userinfo 200을 전제로 하므로 수정 전에는 모든 SSO 교환이 실패했다.
이전 노트가 "Browser Use CORS 차단"으로 결론 낸 지점이 바로 이 seam이었다 — P0-1이 실제 원인으로 확정.

재현·검증 스크립트: `verify-openid-scope.sh` (일회용 realm p01-verify를 만들고 끝에 삭제. 실제
ax-enterprise realm은 건드리지 않는다). 사용자 환경에서 그대로 재확인 가능.
