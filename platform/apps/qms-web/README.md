# QMS Web Workbench

검사기준 승인과 Inspection Lot·NCR·CAPA 현황 API를 확인하는 개발용 Next.js 화면이다.

```bash
pnpm --filter @ax/qms-web dev
```

브라우저에서 `http://localhost:3004`을 열고 Keycloak에서 발급한 QMS 역할별 Access Token을 입력한다. 토큰은 브라우저 세션에만 남으며 저장소나 서버 환경 변수에 보관하지 않는다.

검사기준 흐름에서는 Engineer 토큰으로 생성과 제출을 수행한 뒤, Reviewer 토큰으로 검토하고 Approver 토큰으로 활성화한다. 화면은 역할을 대체하거나 SoD 검사를 우회하지 않는다.

기본 업스트림은 `http://127.0.0.1:4070/api/v1`이다. 다른 QMS API 주소가 필요하면 Web 서버에 `QMS_API_BASE_URL`을 설정한다.
