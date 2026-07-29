# PLM Web Workbench

PLM 제품과 Revision API를 확인하는 개발용 Next.js 화면이다.

```bash
pnpm --filter @ax/plm-web dev
```

브라우저에서 `http://localhost:3001`을 열고, Keycloak에서 발급한 역할별 Access Token을 입력한다. 토큰은 브라우저 세션에만 남으며 저장소나 서버 환경 변수에 보관하지 않는다.

기본 업스트림은 `http://127.0.0.1:4040/api/v1`이다. 다른 PLM API 주소가 필요하면 Web 서버에 `PLM_API_BASE_URL`을 설정한다.
