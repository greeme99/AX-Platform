# CRM Web Workbench

CRM Lead·Opportunity와 서비스·Claim 현황 API를 확인하는 개발용 Next.js 화면이다.

```bash
pnpm --filter @ax/crm-web dev
```

브라우저에서 `http://localhost:3003`을 열고, Keycloak에서 발급한 CRM 역할별 Access Token을 입력한다. 토큰은 브라우저 세션에만 남으며 저장소나 서버 환경 변수에 보관하지 않는다.

기본 업스트림은 `http://127.0.0.1:4060/api/v1`이다. 다른 CRM API 주소가 필요하면 Web 서버에 `CRM_API_BASE_URL`을 설정한다.
