# AX Portal SSO 접근 체계 & Launch 설계 (2026-07-31)

## Executive Summary

Enterprise Portal의 SSO를 **3-티어 권한 체계**로 정의한다. 상위 역할(Admin·Master·PMO)은 전체
시스템 SSO, 2개 이상 시스템에 등록된 사용자는 **등록 시스템에 한해** SSO, 그 외는 개별 시스템 계정
로그인이다. 판정은 Keycloak 역할·그룹을 원천으로 포털이 수행한다. 배포 전까지 모든 로그인은 임시
통일 계정 `greeme / <AX_TEMP_PASSWORD>` 으로 접근한다. 계통도 순서대로 서버를 올리는 `AX-EP Launch.command`
더블클릭 실행 파일을 제공한다.

---

## 1. SSO 접근 3-티어

| 티어 | 대상 | 로그인 방식 | 판정 근거 |
|---|---|---|---|
| 1 | Admin · Master · PMO | 전체 시스템 SSO | realm role `portal-admin`/`portal-master`/`portal-pmo` 중 1개 이상 |
| 2 | 2개 이상 시스템 사용자 | 등록 시스템에 한해 SSO | 그룹 `sys-*` 소속 수 ≥ 2 → 해당 시스템만 |
| 3 | 그 외(0~1개 등록) | 개별 시스템 계정 로그인 | 상위 역할 없음 · 등록 시스템 ≤ 1 |

판정 로직(포털 `sso.js`, userinfo 클레임 기반):

```
portal_roles ∩ {portal-admin, portal-master, portal-pmo} ≠ ∅   → 티어1 (all)
else entitled_systems(sys-*) 개수 ≥ 2                          → 티어2 (그 시스템만)
else                                                           → 티어3 (개별 로그인)
```

포털은 각 시스템 카드를 이 판정에 따라 **`SSO`(초록) / `개별 로그인`(주황)** 배지로 표시하고,
개별 로그인 카드는 해당 시스템의 로그인 페이지로 링크를 바꾼다.

---

## 2. Keycloak 구성 (원천 데이터)

`infra/keycloak/seed-portal-rbac.sh` 가 멱등 등록한다.

| 종류 | 이름 | 용도 |
|---|---|---|
| realm role | `portal-admin`, `portal-master`, `portal-pmo` | 티어1 전체 SSO |
| group | `sys-mes` `sys-plm` `sys-wms` `sys-qms` `sys-crm` `sys-ppmrp` `sys-scm` `sys-erp` `sys-rnd` | 시스템별 등록(엔타이틀먼트) |
| mapper | `entitled-systems` (group membership → `entitled_systems`) | 포털이 등록 시스템 판정 |
| mapper | `portal-roles` (realm roles → `portal_roles`) | 포털이 상위 역할 판정 |

두 매퍼 모두 `userinfo.token.claim=true` 로 두어 포털이 userinfo 한 번으로 판정한다.

검증(샌드박스 Keycloak 26.0.5 실측):
- `greeme` → `portal_roles=[…, portal-admin, …]`, → 티어1 전체 SSO.
- 상위역할 없는 `twosys`(sys-erp·sys-rnd) → `entitled_systems=[sys-erp, sys-rnd]`, → 티어2 그 2개만 SSO.

---

## 3. 임시 통일 계정 (배포 전 전용)

| 대상 | 주입 위치 | 스크립트 |
|---|---|---|
| SSO(Keycloak) | user `greeme` (portal-admin) / `<AX_TEMP_PASSWORD>` | `seed-portal-rbac.sh` |
| 앱 로컬(개별 로그인) | 각 앱 사용자 테이블에 `greeme@ax.local` / `<AX_TEMP_PASSWORD>` | `seed-temp-credentials.sh` (best-effort) |

`seed-temp-credentials.sh` 는 백엔드/DB가 있는 앱만 채우고 없으면 조용히 건너뛴다(프런트 전용 기동과
호환). ERP는 자체 해시로 주입 검증 완료(비밀번호 검증 통과). R&D는 Postgres 기동 시 주입된다.

> 보안 주의: `greeme/<AX_TEMP_PASSWORD>` 은 개발 편의용이다. 배포 전 반드시 계정 삭제·비밀번호 정책 복원.
> 비밀번호는 저장소 파일에 남기지 않고 런처/스크립트 실행 시 환경변수로만 흐른다.

---

## 4. AX-EP Launch (실행 파일)

`AX-Platform/AX-EP Launch.command` — macOS 더블클릭. 계통도 순서로 기동한다.

1. 티어0: Keycloak(docker compose) 기동 → `seed-web-sso-clients` + `seed-portal-rbac` + `seed-temp-credentials`.
2. 티어5: 업무 Web 9종 dev 서버 기동(포트 표대로) + 정적 포털(:3010). 이미 뜬 포트는 재사용, node_modules 없으면 최초 1회 설치.
3. Chrome 새 창으로 `http://localhost:3010` 오픈.

로그는 `.ax-portal-logs/`, PID는 `pids.txt`. 종료는 `AX-EP Stop.command`(역순, Keycloak은 기본 유지).

| 시스템 | 포트 | 시스템 | 포트 |
|---|---|---|---|
| MES | 3000 | PP/MRP | 3006 |
| PLM | 3001 | R&D | 3007 |
| WMS | 3002 | SCM | 3009 |
| CRM | 3003 | ERP | 5183 |
| QMS | 3004 | Portal | 3010 |

> 범위는 frontends + Keycloak. 백엔드 API 없이도 화면과 SSO 카드 분기는 동작한다. ERP·R&D의 실제
> 도메인 세션 교환까지 보려면 해당 API를 함께 기동한다(LOCAL-RUNBOOK.md 경로 B).

---

## 5. Trade-off & 다음에 다듬을 것

- **엔타이틀먼트 원천을 Keycloak 그룹으로 단일화** → IdP 한 곳에서 관리, 앱과 이원화 없음. 대신 그룹
  구성 변경 시 재로그인 필요(토큰 갱신). 실시간성이 필요하면 그룹 변경 이벤트 훅을 추가한다.
- **개별 로그인 경로**는 현재 포털이 각 앱 로그인 페이지로 링크만 바꾼다. 앱별 로컬 로그인 UI 완성도는
  앱마다 다르므로(ERP·R&D는 있음), 티어3 UX 표준화는 후속.
- **azp/서명 검증**은 ERP·R&D API에 이미 반영(P0-2). 나머지 7개 시스템에 SSO를 확장할 때 동일 패턴 적용.
- 배포 파이프라인에 **임시계정 제거 게이트**를 넣어 `greeme/<AX_TEMP_PASSWORD>` 이 운영에 새지 않게 한다.

---

## 6. 장애 조치 기록 — ERP·R&D `error=login_required` (2026-07-31)

### 증상
포털 로그인 후에도 ERP(:5183)·R&D(:3007)가 `?error=login_required`와 함께
"All-in-One에서 먼저 로그인한 뒤 다시 접속하세요"만 표시. 두 화면 모두 접속 불가.

### 근본 원인 — 시드 스크립트 2개가 같은 계정을 두고 충돌
런처가 순서대로 실행하는 두 스크립트가 **같은 이메일에 서로 다른 username을 주장**했다.

| 스크립트 | username | email |
|---|---|---|
| `seed-web-sso-clients.sh` (AX_PORTAL_SSO_EMAIL 전달 시) | `greeme@ax.local` | `greeme@ax.local` |
| `seed-portal-rbac.sh` | `greeme` | `greeme@ax.local` |

결과는 실행 순서에 따라 둘 중 하나였다.
- 신규 환경: 웹클라이언트 시드가 `greeme@ax.local`을 만들고 → rbac 시드는 이메일 중복 409로 **실패**.
  사용자가 ID `greeme`로 로그인하면 **계정이 없어 실패** → Keycloak 세션 미생성.
- 기존 환경: rbac이 만든 `greeme`를 웹클라이언트 시드가 `greeme@ax.local`로 **rename 시도** →
  Keycloak 24+는 username 변경을 거부(`error-user-attribute-read-only`, HTTP 400) → 시드 **중단**.

Keycloak 세션이 없으니 ERP·R&D의 `prompt=none` 요청은 정상적으로 `login_required`를 반환한다.
즉 **ERP·R&D 코드 문제가 아니라 계정 시드 문제**였다.

### 조치
1. **계정 소유권 단일화.** 런처가 `seed-web-sso-clients.sh`에 `AX_PORTAL_SSO_EMAIL`을 더는 넘기지
   않는다. 임시 계정은 `seed-portal-rbac.sh`가 단독 소유한다.
2. **username 변경 금지.** rbac 시드는 생성용/갱신용 JSON을 분리해 갱신 시 username을 보내지 않는다.
3. **충돌 계정 자동 복구.** username이 어긋난 기존 임시계정을 발견하면 삭제 후 올바른 ID로 재생성한다
   (개발 전용 계정에 한정).
4. **셀프테스트 추가.** `check-sso-login.sh` 가 실제 토큰 발급·userinfo·티어 판정까지 확인한다.
   런처가 기동 시 자동 실행하고 실패하면 화면에 원인을 출력한다.
5. **원클릭 복구 파일.** `AX-EP Fix SSO.command` — 재시드 + 자동 복구 + 셀프테스트.

### 검증 (Keycloak 26.0.5 실측)
- 신규 realm: 클라이언트·RBAC 시드 성공 → `greeme` 로그인 → `portal_roles=[portal-admin]` → 티어1.
- 깨진 상태(username=`greeme@ax.local`) 재현 → Fix SSO 실행 → `greeme`로 재생성 → 셀프테스트 통과.

### 사용자 조치 순서
1. `AX-EP Fix SSO.command` 더블클릭.
2. 포털(:3010)에서 `greeme` / `<AX_TEMP_PASSWORD>` 로 로그인.
3. **이미 열려 있던 ERP·R&D 탭은 반드시 새로고침** (login_required 화면이 캐시처럼 남아 있다).

---

## 7. ERP·R&D 직접 SSO 로그인 (2026-07-31)

### 배경
MES·PLM·WMS·QMS·CRM·PP/MRP·SCM은 자체 인증이 없어 포털 카드에서 바로 열린다. 반면 ERP·R&D는
Keycloak 세션이 없으면 `prompt=none` 실패 후 "All-in-One에서 먼저 로그인하세요" 안내에서 멈춰,
포털을 반드시 거쳐야 했다. 두 시스템도 **자체 화면에서 바로 SSO 로그인**이 되도록 바꿨다.

### 변경
- `startInteractiveSsoLogin()` 추가 — `prompt` 없이 authorize로 보내 Keycloak 로그인 화면을 띄운다.
  silent(`prompt=none`)와 **별도 가드 키**를 써서 리다이렉트 루프를 막는다.
- 진입 시 흐름: `silent(prompt=none)` → `login_required`면 **자동으로 대화형 로그인 진입**.
  세션이 있으면 silent에서 그대로 통과하므로 기존 무입력 SSO는 유지된다.
- 로그인 화면 버튼을 "All-in-One 로그인으로 이동"(링크) → **"AX Platform SSO 로그인"(직접 로그인)** 으로 교체.
  포털 이동은 보조 링크로 남겼다.
- `isSessionMissingError()`로 `login_required`/`interaction_required`만 자동 재시도 대상으로 한정한다.
  그 외 에러(`invalid_scope` 등)는 기존대로 메시지를 표시한다.

### 검증
- ERP·R&D 타입체크 통과.
- 흐름 시뮬레이션: 세션 없음 → `authorize(prompt=none)` → `authorize(interactive)` 2회로 종료.
  반복 실패해도 3회째는 메시지로 끝나 무한 루프가 없다.

### 적용
ERP·R&D dev 서버 재시작 후 브라우저 **하드 리로드**(⌘⇧R). 이전 탭에는 옛 번들과
`sessionStorage` 가드가 남아 있을 수 있다.

---

## 8. 2차 장애 조치 — 인증은 되는데 로그인이 안 끝남 (2026-07-31)

### 증상
- R&D: **"R&D 접근 권한이 없습니다."**
- ERP: **"SSO 로그인에 실패했습니다"**

R&D 메시지가 결정적 단서다. 이건 Keycloak 인증이 **성공**하고 API가 토큰 서명·azp까지 검증한 뒤
`prisma.user.findUnique({email})`에서 사용자를 못 찾아 반환한 403이다. 즉 SSO 체인은 살아 있고,
막힌 곳은 **앱 로컬 계정 프로비저닝**이다.

### 원인 2건

**(1) R&D — 앱 DB에 계정이 없었다.**
`seed-temp-credentials.sh`가 `.env`를 읽지 않아 `DATABASE_URL`이 비었고, Prisma 호출이 실패한 뒤
**조용히 건너뛰었다**(실패를 출력하지 않는 best-effort 설계의 부작용). 그래서 `greeme@ax.local`이
R&D Postgres에 한 번도 생성되지 않았다.

**(2) ERP — 백엔드 API가 없었다.**
ERP DB에는 `greeme@ax.local`이 이미 있었다(검증 완료, 비밀번호 검증 통과). ERP 프런트(:5183)는
`/api`를 `127.0.0.1:8000`으로 프록시하는데, 런처가 **프런트만** 띄워 API가 없었다. 토큰 교환 요청이
네트워크 단계에서 실패해 일반 메시지가 표시됐다.

### 조치
1. `seed-temp-credentials.sh`가 `apps/api/.env` → 루트 `.env` 순으로 **DATABASE_URL을 로드**한다.
2. **조용한 건너뜀 금지.** 실패 시 원인(모듈 없음/DB 연결 실패)과 해결 명령을 출력한다.
3. 런처에 **티어 4(ERP·R&D API)** 기동을 추가했다. ERP는 uvicorn :8000, R&D는 `pnpm dev:api` :4080,
   각각 `OIDC_ISSUER`·`OIDC_ALLOWED_AZP`를 주입한다. API 기동 후 계정 주입을 한 번 더 실행한다.
4. `AX-EP Fix SSO.command`에 **앱 계정 주입 + API 점검** 단계를 추가했다. API가 죽어 있으면
   "이 상태면 SSO 로그인에 실패가 뜬다"와 함께 기동 명령을 출력한다.

### 교훈
"best-effort로 조용히 건너뛰기"가 진단을 가렸다. 로그인 경로처럼 실패가 곧 장애인 구간에서는
**실패를 반드시 드러내야** 한다.

---

## 9. 3차 장애 조치 — ERR_CONNECTION_REFUSED (2026-07-31)

### 증상
`AX-EP Fix SSO` → `AX-EP Launch` 실행 후 Chrome에서
**"localhost에서 연결을 거부했습니다 · ERR_CONNECTION_REFUSED"**.

### 원인 — 런처 창을 닫는 순간 서버가 함께 죽었다
런처가 dev 서버를 `( cd dir && cmd & )` 형태의 **서브셸 백그라운드 잡**으로 띄웠다. 이 방식은
프로세스가 터미널의 프로세스 그룹에 남는다. 런처 마지막의 "엔터를 누르면 이 창을 닫습니다"에서
엔터를 누르면 스크립트가 끝나고 Terminal 창이 닫히며 **프로세스 그룹 전체에 SIGHUP**이 전달돼
포털(:3010)과 9개 dev 서버가 모두 종료됐다. 그 뒤 브라우저 접속은 당연히 거부된다.

부차 원인 2건도 같이 잡았다.
- 브라우저를 **포털 기동 확인 없이** 열었다(최대 20초 대기 후 무조건 오픈). 첫 빌드가 느린 dev 서버는
  이 시간 안에 못 뜬다.
- 기동 실패를 화면에 알리지 않아, 어떤 시스템이 안 떴는지 알 수 없었다.

### 조치
1. **`spawn()` 도입 — `nohup` + `disown`.** 서버를 터미널 프로세스 그룹에서 분리해 창을 닫아도
   계속 실행된다.
2. **`wait_port()` 도입.** 포트가 실제로 열릴 때까지 대기하고, 실패하면 해당 로그의 끝부분을 출력한다.
3. **기동 상태 표.** 9개 웹 + 포털 + ERP/R&D API를 포트 기준으로 하나씩 ✔/x로 보여준다.
4. **브라우저는 포털이 뜬 뒤에만 연다.** 안 뜨면 열지 않고 `portal.log` 확인을 안내한다.
5. **의존성 설치 실패를 검출**해 `npm/pnpm install` 로그를 지목한다.
6. `AX-EP Stop.command`가 PID뿐 아니라 **포트 기준으로도 정리**하고, ERP(8000)·R&D(4080) API까지 내린다.

### 검증
`spawn`/`wait_port` 로직을 그대로 떼어내 실행 — 정상 서버는 부모 셸 종료 후에도 **생존 확인**,
실패하는 프로세스는 `x`와 함께 로그 원인("의도적 실패")이 출력되는 것을 확인했다.

---

## 10. 4차 조치 — "적절한 접근 권한이 없기 때문에 실행할 수 없습니다" (2026-07-31)

### 증상
Finder에서 `AX-EP Fix SSO.command` 더블클릭 시 macOS가 실행을 거부.

### 원인 — 파일 편집으로 실행 비트(+x)가 떨어졌다
`Fix SSO.command`의 권한이 `-rw-------`였다(다른 두 .command는 `-rwx------` 유지).
스크립트를 수정할 때 파일이 새로 쓰이면서 실행 비트가 사라졌고, Finder는 +x 없는 `.command`를
실행하지 못한다. `seed-web-sso-clients.sh`도 같은 상태였다.

### 조치
1. 모든 `.command`와 `platform/infra/keycloak/*.sh`, `platform/*.sh`에 **+x 재부여**.
2. **`AX-EP 권한복구.command` 추가** — 실행 권한을 일괄 복구하고 `com.apple.quarantine`
   확장속성도 제거한다(외부에서 받은 파일 대비).
3. **자체 복구 내장.** `Fix SSO`와 `Launch`가 시작 시 관련 스크립트에 `chmod +x`를 수행해
   같은 문제가 재발해도 스스로 회복한다.

### 참고
`.command`가 아예 실행되지 않을 때는 터미널에서 `bash "파일경로"`로 직접 실행할 수 있다.
스크립트 내부는 하위 스크립트를 `bash script.sh` 형태로 호출하므로 +x가 없어도 동작한다.

---

## 11. 5차 조치 — 세 화면의 오류는 원인이 각각 달랐다 (2026-08-01)

증상 3개를 각각 근거로 확인했다. 추측 없이 코드/설정에서 확인한 내용만 적는다.

### (1) ERP·R&D → 8081로 이동 후 멈춤
**원인: Keycloak이 아예 기동돼 있지 않았다.** 스크린샷의 `localhost:8081/realms/ax-enterpri…`가
`ERR_CONNECTION_REFUSED`인 것이 직접 증거다. ERP·R&D는 설계대로 authorize 엔드포인트로 리다이렉트했고,
그 대상이 없으니 멈춘 것이다.

진짜 문제는 **런처가 Keycloak 실패를 경고만 하고 계속 진행**한 점이다. 반쪽 상태로 9개 웹을 띄워
원인을 더 찾기 어렵게 만들었다.

> 조치: **하드 게이트**. `docker` 명령 유무 → Docker 데몬 실행 여부 → 8081 응답까지 확인하고,
> 하나라도 실패하면 **런처를 즉시 중단**하고 해결 방법을 출력한다. 반쪽 기동을 없앴다.

### (2) SCM Portal — "API 연결 실패 / Failed to fetch"
**원인: SCM API(4090)를 런처가 아예 기동하지 않았다.** 4차 조치에서 ERP(8000)·R&D(4080)만 추가하고
SCM을 빠뜨렸다.

> 조치: 티어 4에 **SCM API(`pnpm dev:api`, :4090)** 추가. `AX-EP Stop`도 4090을 정리한다.

### (3) MES — `/login?callbackUrl=…` + ChunkLoadError
두 가지가 겹쳤다.

- **MES는 Keycloak SSO가 아니라 자체 NextAuth 게이트를 쓴다.** `src/middleware.ts`가 토큰이 없으면
  `/login?callbackUrl=…`로 리다이렉트한다. 같은 파일에 `NEXT_PUBLIC_DEMO_MODE === 'true'`면 게이트를
  통과시키는 분기가 있다.
- **`ChunkLoadError: Loading chunk app/layout failed`** 는 stale `.next` 캐시다. 이전 실행이
  SIGHUP으로 비정상 종료되며 캐시가 깨진 채 남았다(3차 조치 이전 런처의 부작용).

> 조치: MES를 `NEXT_PUBLIC_DEMO_MODE=true`로 기동해 자체 게이트를 연다(로컬 시연 전용).
> 그리고 Next 앱 기동 전에 **`.next` 캐시를 삭제**한다(`AX_KEEP_NEXT_CACHE=1`로 끌 수 있음).

**검증**: `@next/env` 소스에서 `.env` 로딩이 `typeof p[key] === "undefined"`일 때만 값을 채우는 것을
확인했다. 즉 셸에서 넘긴 `NEXT_PUBLIC_DEMO_MODE`가 `.env.local`에 덮이지 않는다.

### 반성
증상마다 하나씩 대응하느라 **"인프라 티어가 실제로 떠 있는가"** 라는 공통 전제를 매번 확인하지 않았다.
하드 게이트와 상태 표를 넣은 이유가 이것이다 — 다음부터는 전제가 깨지면 그 자리에서 멈춘다.

---

## 12. 최종 원인 확정 — ERP는 PyJWT 미설치, R&D는 PostgreSQL 미기동 (2026-08-01)

앞선 조치들이 SSO 체인 자체는 고쳤지만 로그인이 끝나지 않은 진짜 이유를 파일 검사로 확정했다.

### ERP — `.venv`에 PyJWT가 없었다 (확정)
```
AX-ERP/prototype/.venv/.../site-packages/  →  sqlalchemy ✔  uvicorn ✔  jwt ✘  cryptography ✘
```
P0-2에서 `app/oidc.py`에 `import jwt`를 추가하고 `requirements.txt`에 `PyJWT[crypto]`를 넣었지만,
**기존 venv에 재설치가 이뤄지지 않았다.** `app/main.py`가 `app.oidc`를 import하므로 ERP API는
기동 즉시 `ModuleNotFoundError: No module named 'jwt'`로 죽는다. → :8000 없음 → 프런트는
"SSO 로그인에 실패했습니다"만 표시.

**실측 검증**: 깨끗한 venv에 `requirements.txt`를 설치한 뒤
- `import jwt, uvicorn, sqlalchemy, httpx` → 4개 모두 OK
- `app.oidc` import → OK
- ERP API 기동 → `/health` **200**, `/api/auth/sso`(토큰 없음) **401**, (엉터리 토큰) **503**
- 기동 로그에 `Running upgrade 0009 -> 0010` — is_active 마이그레이션 자동 적용 확인

### R&D — PostgreSQL(5432)이 없었다
R&D는 Prisma/PostgreSQL을 쓴다(`provider = "postgresql"`,
`DATABASE_URL=postgresql://axuser:***@localhost:5432/axplatform`). 런처는 **Postgres를 확인도
기동도 하지 않았다**(`grep postgres|5432` → 0건). DB가 없으면 API가 조회에서 실패하고, 브라우저에는
**"Failed to fetch"** 로만 보인다 — 스크린샷과 정확히 일치.

### 조치 (런처가 스스로 준비하도록)
1. **ERP 자동 부트스트랩**: venv 없으면 생성 → `import jwt,uvicorn,sqlalchemy,httpx` 검사 →
   실패 시 `pip install -r requirements.txt` → `alembic upgrade head` → API 기동.
   PyJWT가 끝내 없으면 **기동하지 않고 원인을 출력**한다.
2. **R&D DB 선확인**: `nc -z 127.0.0.1 5432`로 Postgres를 확인하고, 없으면 **실행 명령을 출력**한다.
   DB가 있으면 `pnpm db:generate && db:migrate` 후 API를 띄운다.
3. **SSO 최종 검증 게이트**: 마지막에 Keycloak(8081)·ERP API(8000)·R&D API(4080)·두 웹을 점검해
   "ERP·R&D 모두 SSO 로그인 가능 상태"인지 한 줄로 판정하고, 실패 시 1순위 원인과 로그 경로를 지목한다.

### 교훈 (반복된 실패의 진짜 원인)
의존성을 **추가**했으면 그 의존성이 **설치되는 경로까지** 책임져야 했다. requirements.txt만 고치고
"사용자가 재설치하겠지"라고 가정한 것이 ERP 장애의 원인이었고, 여러 차례 다른 곳을 파게 만들었다.
런타임 전제(의존성·DB·IdP)는 런처가 검사하고, 못 고치면 그 자리에서 멈춘다.
