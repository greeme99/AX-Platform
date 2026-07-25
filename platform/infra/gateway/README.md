# API Gateway (dev) — MES 수렴 PoC WP3

09 MES PoC WP3의 경량 Gateway다. MES API를 Gateway 뒤로 배치해 `/api/v1/mes/*`로 라우팅하고, 직접 접근을 차단한다.

## 구성

- `nginx.conf` — 리버스 프록시. `/api/v1/mes/` → `mes-api:4000`. Authorization 헤더 미제시 시 401(1차 게이트).
- `docker-compose.yml` — Gateway(8080)만 외부 공개. MES API는 `ax-edge` 내부 네트워크로만 접근.

## 다층 방어 (ADR-006)

- **1차 (Gateway).** 토큰 존재 강제 + 라우팅 + 직접 접근 차단.
- **2차 (서비스).** `packages/auth`의 `AxJwtGuard`가 Keycloak JWKS로 서명·클레임을 암호 검증.

운영 승격 시 Kong/APISIX로 JWKS 검증·레이트리밋·감사 로깅을 이관한다(ADR-004).

## 실행 (사용자 환경)

```
# 1) ax-edge 네트워크 생성
docker network create ax-edge
# 2) MES api를 ax-edge에 조인해 기동(AX-MES compose)
# 3) Gateway 기동
docker compose -f infra/gateway/docker-compose.yml up -d
# 4) 검증 — 직접 접근 차단, Gateway 경유율 100%, p95 +20ms 이내(09 성공기준 3)
curl -i localhost:8080/api/v1/mes/health   # 401(토큰 없음)
curl -i -H "Authorization: Bearer <token>" localhost:8080/api/v1/mes/health
```

## 검증 상태

- 설정 파일 제공 완료. 런타임 스모크(직접 접근 차단·p95)는 MES API·Keycloak 기동 후 사용자 환경에서 수행 [후속].
- MES API base path 정합(prefix strip 여부)은 통합 시 확인 [확인 필요].

## 2026-07-21 정정 및 검증 도구 (Wave 2 W2-4)

**결함 정정 1건.** `nginx.conf`의 rewrite가 `/api/v1/mes/(.*)` → `/$1` 로 prefix를 완전히 제거하고 있었다. MES api는 `setGlobalPrefix('api')`를 쓰므로 이 상태로는 모든 요청이 **404**가 된다. `/api/$1` 로 정정했다. 최초 작성 시 "MES base path 정합은 통합 시 확인"으로 미뤄 둔 항목이다.

**호스트 기동용 변형 추가.** MES api를 컨테이너가 아니라 호스트에서 `npm run start:dev`로 띄우는 경우가 많아 `nginx.host.conf`를 추가했다. upstream만 `host.docker.internal:4000`으로 다르고 라우팅 규칙은 동일하다.

```
docker run --rm -p 8080:8080 \
  -v "$PWD/nginx.host.conf:/etc/nginx/nginx.conf:ro" \
  nginx:1.27-alpine
```

**검증 스크립트.** `AX-Platform/platform/wave2-mes-gate-check.sh`가 WP2·WP3 게이트를 함께 판정한다.

```
cd AX-Platform/platform
bash wave2-mes-gate-check.sh
```

인증 모드를 먼저 판정해 해당 항목만 실행한다. `dual`이면 무토큰 차단 검증은 SKIP하고, 성공기준 2 판정을 위해 `AUTH_MODE=oidc` 재기동을 안내한다.

