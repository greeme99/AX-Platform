# AX-QMS 운영 패키징 (O2, DEC-QMS-WEB-041)

QMS api+web 컨테이너 이미지와 운영 compose. PostgreSQL·Keycloak·gateway는 기존 인프라를 쓰고 `qms.env`로 연결한다.

## 1. 이미지 빌드 (platform/ 루트에서)

태그는 git short SHA, 계약 버전(AX-QMS `domains/core/contracts/openapi.yaml`의 `info.version`)은 이미지 라벨이다.

```bash
export QMS_TAG=$(git rev-parse --short HEAD) CONTRACT_VERSION=0.17.1-o1
docker build -f apps/qms/Dockerfile --build-arg GIT_SHA=$QMS_TAG --build-arg CONTRACT_VERSION=$CONTRACT_VERSION -t ax/qms-api:$QMS_TAG .
# NEXT_PUBLIC_*는 번들에 박히므로 환경마다 다시 빌드한다.
docker build -f apps/qms-web/Dockerfile --build-arg GIT_SHA=$QMS_TAG --build-arg CONTRACT_VERSION=$CONTRACT_VERSION \
  --build-arg NEXT_PUBLIC_OIDC_ISSUER=https://<keycloak-host>/realms/ax-enterprise \
  --build-arg NEXT_PUBLIC_PORTAL_URL=https://<portal-host> -t ax/qms-web:$QMS_TAG .
```

`GET /api/v1/health`의 `version`이 이미지의 SHA를 돌려준다(실행 중 빌드 확인).

## 2. 설정

`cp qms.env.example qms.env` 후 값을 채운다. `qms.env`는 커밋하지 않는다. 운영 필수: `DATABASE_URL`, `OIDC_ISSUER`, `OIDC_ALLOWED_AZP`, `ARCHIVE_URL`(없으면 기동 실패). `DATABASE_URL`의 `connection_limit`은 DB `max_connections` ÷ API 인스턴스 수 이하로 명시한다.

## 3. 마이그레이션 (배포 전 1회성 작업, 기동 시 자동 적용 안 함)

```bash
cd infra/qms
docker compose --profile migrate run --rm qms-migrate   # prisma migrate deploy
```

- 새 DB: `0_init` baseline부터 적용된다.
- 기존 `prisma db push`로 만든 DB(개발·시험): 스키마가 baseline과 같은지 먼저 확인하고(`prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code`가 0), 그다음 한 번만 `prisma migrate resolve --applied 0_init`으로 이력에 편입한다. 다르면 편입하지 말고 차이를 먼저 해소한다.
- 이후 스키마 변경은 `prisma migrate dev --create-only`로 마이그레이션 파일을 만들어 커밋한다. 운영 DB에 `db push`는 쓰지 않는다.
- BI 읽기 전용 뷰·롤은 별도 절차(`apps/qms/bi/README.md`).

## 4. 기동·중지

```bash
docker compose up -d          # qms-api 헬스(/api/v1/health/live) 통과 후 qms-web 기동
docker compose ps
docker compose down           # 볼륨(qms-documents)은 남는다. -v는 통제문서 원본을 지우므로 쓰지 않는다.
```

- 통제문서 원본은 `qms-documents` 볼륨(`/data/documents`)에 있다. 백업 대상(O3).
- 준비 상태: `GET /api/v1/health/ready`(DB·outbox·archive).
- 롤백: 이전 `QMS_TAG`로 `docker compose up -d`. 마이그레이션은 앞으로만 간다. 되돌릴 스키마 변경은 새 마이그레이션으로 만든다.

## 검증 범위

A-PC에는 docker가 없어 Dockerfile·compose의 실제 빌드·기동은 docker가 있는 PC나 서버에서 확인한다(O4). baseline 마이그레이션은 A-PC 내장 PG에서 새 DB 적용과 drift 0을 확인했고, 그 DB에서 E2E p7·p10·p12·p13이 통과했다.
