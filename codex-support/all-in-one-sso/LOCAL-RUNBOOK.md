# 로컬 구동·화면 점검 런북 (2026-07-31)

내 컴퓨터(macOS)에서 AX-Platform과 하위 시스템을 띄우고, 이번에 바꾼 **SSO**와 **대시보드 룩앤필**을
직접 확인하기 위한 순서다. 두 갈래로 나눈다.

- **경로 A — 빠른 화면 확인.** 백엔드 없이 대시보드가 렌더되는 화면(MES·PP/MRP·CRM·QMS·PLM·WMS 워크벤치)만 띄워 룩앤필 통일을 눈으로 확인한다.
- **경로 B — SSO 전체 흐름.** Keycloak + ERP·R&D를 띄워 "한 번 로그인 → 무입력 진입"과 대시보드를 실제 데이터로 확인한다.

먼저 A로 화면을 확인하고, SSO까지 볼 때 B로 넘어가길 권한다.

## 포트 맵

| 시스템 | 종류 | 포트 | dev 명령 | 백엔드 |
|---|---|---|---|---|
| All-in-One 포털 | 정적 | 3010 | `python3 -m http.server 3010` | 없음 |
| MES 포털 | Next | 3000 | `npm run dev` | 선택(목업 fallback) |
| PLM 워크벤치 | Next | 3001 | `npm run dev` | 플랫폼 API |
| WMS 워크벤치 | Next | 3002 | `npm run dev` | 플랫폼 API |
| CRM 워크벤치 | Next | 3003 | `npm run dev` | 플랫폼 API |
| QMS 워크벤치 | Next | 3004 | `npm run dev` | 플랫폼 API |
| PP/MRP | Next | 3006 | `npm run dev -- -p 3006` | SQLite(dev.db) |
| R&D Web | Next | 3007 | `npm run dev -- -p 3007` | R&D API 4080 (+Postgres) |
| SCM Web | Next | 3009 | `npm run dev` | SCM API 4090 |
| ERP | Vite→FastAPI | 5183 / 8000 | `run_server.command` | FastAPI(SQLite) |
| Keycloak | Docker | 8081 | compose | — |

> 워크벤치 4종(CRM·QMS·PLM·WMS)은 토큰이 없으면 KPI가 0으로 표시된다 — 룩앤필 확인에는 충분하다.

---

## 사전 준비

```bash
# 저장소 루트
cd ~/Claude/workspace
node -v   # 20+ 권장
python3 -V
docker version   # 경로 B에서 Keycloak용
```

pnpm이 필요한 앱(R&D·SCM)은 `corepack enable` 후 `pnpm -v`로 확인한다.

---

## 경로 A — 빠른 화면 확인 (백엔드 없음)

각 명령은 **별도 터미널 탭**에서 실행한다. 한 탭 = 한 서버.

### A-1. MES 포털 (대시보드 기준 화면)

```bash
cd ~/Claude/workspace/AX-MES/mes-portal
npm install      # 최초 1회
npm run dev      # http://localhost:3000
```

확인: `http://localhost:3000` → **주요 KPI** 카드(상태 점·추세·배지·하단 상태바)와 **메뉴** 그리드가
제공 이미지와 동일한 룩앤필인지. 이 화면이 전사 기준이다.

### A-2. PP/MRP

```bash
cd ~/Claude/workspace/AX-PP_MRP
npm install
npx prisma generate           # 최초 1회 (dev.db는 이미 존재)
npm run dev -- -p 3006        # http://localhost:3006
```

확인: 상단에 **주요 KPI**(계획대비 실적률·미계획 수주·CAPA 초과·납기 임박·불량률…)와 **메뉴** 그리드가
MES와 동일한 카드 스타일로 보이는지. 그 아래 기존 상세 카드는 그대로 유지된다.

### A-3. 워크벤치 4종 (CRM·QMS·PLM·WMS)

각각 별도 탭에서:

```bash
cd ~/Claude/workspace/AX-Platform/platform/apps/crm-web && npm install && npm run dev   # 3003
cd ~/Claude/workspace/AX-Platform/platform/apps/qms-web && npm install && npm run dev   # 3004
cd ~/Claude/workspace/AX-Platform/platform/apps/plm-web && npm install && npm run dev   # 3001
cd ~/Claude/workspace/AX-Platform/platform/apps/wms-web && npm install && npm run dev   # 3002
```

확인: 각 `http://localhost:<포트>` 상단에 **주요 KPI**(값은 0)와 **메뉴** 그리드가 추가됐고 카드
스타일이 MES와 일치하는지. 기존 워크벤치 폼은 그 아래 유지된다.

### A-4. 포털에서 카드 링크 확인

```bash
cd ~/Claude/workspace/AX-Platform/platform/apps/all-in-one-portal
python3 -m http.server 3010   # http://localhost:3010
```

확인: 포털의 시스템 카드가 위에서 띄운 포트로 새 탭에서 열리는지.

---

## 경로 B — SSO 전체 흐름 (Keycloak + ERP·R&D)

### B-1. Keycloak 기동 + 클라이언트 시드

```bash
cd ~/Claude/workspace/AX-Platform/platform/infra/keycloak
docker compose up -d
# ax-enterprise realm이 자동 import된다. 준비될 때까지 10~20초 대기.

# 세 웹 클라이언트(openid+PKCE)와 통합 개발 계정을 시드한다.
# 계정 값은 이 실행에서만 쓰이고 저장소에 남지 않는다.
AX_PORTAL_SSO_EMAIL="admin@standard-erp.local" \
AX_PORTAL_SSO_PASSWORD="원하는_임시_비밀번호" \
bash seed-web-sso-clients.sh
```

시드 후 확인(선택): `bash ~/Claude/workspace/AX-Platform/codex-support/all-in-one-sso/verify-openid-scope.sh`
→ A=403 / B=200이면 P0-1 수정이 유효.

> 시드 계정 이메일은 **ERP·R&D에 이미 존재하는 사용자 이메일**과 같아야 도메인 세션이 발급된다.
> ERP 기본 시드 관리자 이메일은 `admin@standard-erp.local`이다(다르면 각 시스템 사용자에 맞춰 조정).

### B-2. ERP (FastAPI) — P0 반영분 설치가 필요

```bash
cd ~/Claude/workspace/AX-ERP/prototype
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt          # PyJWT[crypto] 포함 (P0-2)
alembic upgrade head                      # 0010_app_user_is_active 적용 (P1-5)
export OIDC_ISSUER=http://localhost:8081/realms/ax-enterprise
export OIDC_ALLOWED_AZP=ax-erp-web
bash run_server.command                   # http://127.0.0.1:8000 (프런트 빌드 후 FastAPI가 서빙)
```

> `run_server.command`는 프런트를 빌드해 FastAPI가 함께 서빙한다. Vite dev(5183)를 따로 쓰려면
> `cd frontend && npm install && npm run dev`.

### B-3. R&D (Nest API + Next Web)

> R&D는 Prisma provider가 **PostgreSQL**이다. Postgres가 필요하다(플랫폼 호스트 5432 또는
> `docker run -e POSTGRES_PASSWORD=... -p 5432:5432 postgres:16`). `DATABASE_URL`을 먼저 지정한다.

```bash
# 탭 1 — API
cd ~/Claude/workspace/AX-R\&D
pnpm install
export DATABASE_URL="postgresql://postgres:비밀번호@localhost:5432/axrnd?schema=public"
pnpm db:generate && pnpm db:migrate && pnpm db:seed   # 최초 1회 (DB 생성 필요 시 먼저 createdb axrnd)
OIDC_ISSUER=http://localhost:8081/realms/ax-enterprise \
OIDC_ALLOWED_AZP=ax-rnd-web \
pnpm dev:api                                           # 4080

# 탭 2 — Web
cd ~/Claude/workspace/AX-R\&D/apps/web
npm run dev -- -p 3007                                 # http://localhost:3007
```

### B-4. SSO 무입력 진입 확인 (핵심 인수)

일반 Chrome 창에서:

1. `http://localhost:3010`(포털) → **로그인** 버튼 → B-1 계정으로 **1회** 로그인.
2. 포털 상단이 `● …로그인됨`으로 바뀌는지.
3. 새 탭 `http://localhost:8000`(ERP) → **비밀번호 재입력 없이** 대시보드 진입되는지.
4. 새 탭 `http://localhost:3007`(R&D) → 동일하게 무입력 진입되는지.
5. ERP·R&D 대시보드가 A-1의 MES와 같은 KPI/메뉴 룩앤필인지.

### B-5. 보안 회귀 실증 (선택)

```bash
# azp 검증: platform-web 토큰으로 ERP /api/auth/sso 호출 → 401 이어야 함
# (verify-openid-scope.sh와 같은 방식으로 repro-cli의 azp를 ax-platform-web으로 바꿔 토큰 발급 후 호출)
```

---

## SCM (경로 B 확장)

SCM 대시보드 KPI는 API가 있어야 렌더된다.

```bash
# 탭 1 — API
cd ~/Claude/workspace/AX-SCM
pnpm install
pnpm dev:api            # 4090

# 탭 2 — Web
cd ~/Claude/workspace/AX-SCM/apps/web
pnpm install            # Tailwind v4 devDependency 포함 (이번에 추가)
pnpm dev                # http://localhost:3009
```

확인: `http://localhost:3009` 상단에 **주요 KPI**와 **메뉴** 그리드가 MES와 동일 스타일로,
그 아래 기존 추이/경보 패널이 유지되는지.

---

## 화면별 확인 포인트 요약

| 화면 | URL | 확인 |
|---|---|---|
| MES(기준) | :3000 | KPI 카드·메뉴 그리드 원본 룩앤필 |
| PP/MRP | :3006 | KPI/메뉴 추가 + 기존 상세 유지 |
| CRM·QMS·PLM·WMS | :3003/:3004/:3001/:3002 | KPI(0)/메뉴 추가, 카드 스타일 일치 |
| SCM | :3009 | KPI/메뉴 + 추이·경보 유지 (API 필요) |
| ERP | :8000 | SSO 무입력 진입 + 통일 대시보드 |
| R&D | :3007 | SSO 무입력 진입 + 통일 대시보드 |
| 포털 | :3010 | 1회 로그인·카드 링크 |

## 자주 겪는 문제

- **ERP·R&D가 로그인 화면에서 Keycloak로 튕김/에러:** Keycloak(8081) 미기동 또는 미시드. B-1 먼저.
- **userinfo 403 / SSO 교환 실패:** `openid` scope 누락. 이번 수정으로 해결되나, 시드를 재실행해 클라이언트 scope를 갱신했는지 확인.
- **ERP `ModuleNotFoundError: jwt`:** `pip install -r requirements.txt` 재실행(PyJWT[crypto]).
- **ERP 403 "ERP 접근 권한 없음":** 시드 계정 이메일이 ERP `app_user`에 없음. 이메일을 기존 사용자와 맞춘다.
- **포트 충돌(3000):** MES·PP/MRP·R&D가 기본 3000이라 충돌한다. 위 표의 `-p` 옵션을 반드시 사용.
