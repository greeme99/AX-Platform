# All-in-One SSO 체크리스트

## 구현 (2026-07-31)

- [x] Keycloak 공개 웹 클라이언트 멱등 시드를 추가한다.
- [x] All-in-One PKCE 로그인과 상태 표시를 구현한다.
- [x] ERP Keycloak 사용자 검증과 도메인 세션 교환을 구현한다.
- [x] R&D Keycloak 사용자 검증과 도메인 세션 교환을 구현한다.
- [x] ERP와 R&D 웹 로그인 화면을 SSO 진입 화면으로 전환한다.
- [x] 변경 파일만 커밋한다.

## 보안 리뷰 반영 (2026-07-31)

- [x] P0-1. 세 클라이언트의 scope에 `openid`를 추가한다. (누락 시 Keycloak 26 userinfo가 403)
- [x] P0-1. 시드가 기본 client scope를 덮어쓰지 않고 병합하도록 고친다.
- [x] P0-2. ERP·R&D가 access token 서명(JWKS RS256)·iss·exp·azp·openid scope를 로컬 검증한다.
- [x] P0-3. R&D `POST /auth/register`에 관리자 가드를 건다.
- [x] P1-4. silent SSO 에러를 전면 처리하고 탭 단위 1회 시도 가드를 넣는다.
- [x] P1-5. ERP `app_user.is_active`를 추가해 R&D `isActive`와 정책을 맞춘다.
- [x] P1-6. 포털이 `prompt=none`을 먼저 시도하고 code를 실제로 교환해 로그인 상태를 검증한다.
- [x] P1-8. redirect_uri에서 fragment를 제거한다. (RFC 6749 §3.1.2)
- [x] 회귀 테스트를 추가한다. ERP 155건 통과(SSO 15건 포함) / R&D auth 15건 통과.
- [x] ERP·R&D 웹, 플랫폼 4개 웹, SCM, PP/MRP, MES 타입체크 통과.

## 남은 인수 항목 — 미완료

아래는 Keycloak과 두 API를 실제로 기동해야 확인 가능하다. **완료로 표기하지 않는다.**

- [ ] ERP에 `pip install -r requirements.txt`(PyJWT[crypto])와 `alembic upgrade head`(0010)를 적용한다.
- [ ] `seed-web-sso-clients.sh` 재실행 후 세 클라이언트의 default scope에 `basic/profile/email/roles/web-origins/acr/ax-claims`가 모두 들어갔는지 확인한다.
- [ ] `scope=openid ax-claims`로 받은 토큰이 userinfo에서 200을 반환하는지 curl로 확인한다. (기존 실패 원인 재현·해소 확인)
- [ ] `ax-platform-web` 토큰으로 ERP `/api/auth/sso`를 호출해 401이 나오는지 확인한다. (azp 검증 실증)
- [ ] Keycloak 세션이 없는 상태로 ERP에 직접 진입해 안내 화면이 1회만 뜨고 리다이렉트 루프가 없는지 확인한다.
- [ ] 일반 Chrome 세션에서 포털 → ERP → R&D 전체 흐름을 비밀번호 1회 입력으로 통과하는지 확인한다.
- [ ] SCM 웹에 `pnpm install`로 Tailwind v4 devDependency를 설치한다.

## 비범위 — 후속 과제로 분리

- [ ] Single Logout(SLO). 현재 ERP·R&D 로그아웃은 Keycloak 세션을 종료하지 않는다.
- [ ] 나머지 7개 시스템(MES·PLM·WMS·QMS·CRM·PP/MRP·SCM) SSO 적용.
- [ ] 운영 전환 시 redirect URI 와일드카드를 정확한 콜백 경로로 축소.
- [ ] R&D 도메인 JWT의 localStorage 저장(XSS 노출) 재검토.
