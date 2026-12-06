# QMS BI (P11, DEC-QMS-WEB-037)

읽기 전용 BI 접속을 위한 별도 스키마 `qms_bi`(뷰 6종 + 회사 매핑표)와 회사별 로그인 롤. Prisma 스키마 밖에서 SQL 파일로만 관리한다.

- `qms-bi.sql`: 멱등 SQL(스키마·그룹 롤 `qms_readonly`·매핑표·뷰 6종·권한). 뷰는 매번 DROP 후 재생성.
- `apply-bi.mjs`: SQL 적용 + 회사별 롤 `qms_ro_<회사>` 생성/비밀번호 갱신 + 매핑 upsert.

## 적용 (apps/qms, qms 소유자 계정)
```
DATABASE_URL=<소유자 URL> QMS_BI_ROLES="1000,3000" QMS_BI_PASSWORD_1000=<비밀번호> QMS_BI_PASSWORD_3000=<비밀번호> node bi/apply-bi.mjs
```
- 회사 코드는 `^[A-Za-z0-9_]{1,32}$`. 비밀번호 env가 없는 회사는 경고 후 건너뛴다. 비밀번호는 출력·파일에 남지 않는다(운영은 시크릿 저장소에서 주입).
- 롤 이름은 `qms_ro_<회사>`(대소문자 그대로). BI 연결은 그 롤로만 한다.
- 새 회사 추가는 `QMS_BI_ROLES`에 코드를 더해 다시 실행. 비밀번호 교체도 같은 방법(재실행).

## 격리 방식
뷰 WHERE 절이 `session_user`→`qms_bi.role_company`로 회사를 정한다. `SET`·`set_config`로 바꿀 수 없다. 매핑이 없는 롤은 0행. BI 롤은 `qms` 스키마·원본 테이블·매핑표 권한이 없다.

## prisma db push와의 관계
`schema.prisma`의 `schemas = ["qms"]`만 `db push` 대상이라 `qms_bi`는 건드리지 않는다. 다만 뷰가 `qms` 테이블 컬럼에 의존하므로, 스키마 변경으로 의존 컬럼을 지우거나 타입을 바꾸면 PostgreSQL이 거부한다. 그때는 `qms-bi.sql`의 뷰 DROP이 먼저 필요하므로 변경 전에 `DROP VIEW qms_bi.v_...`를 하고 변경 후 `apply-bi.mjs`를 다시 실행한다.

대시보드 질의·차트 정의: `AX-QMS/domains/core/g2-web/bi-dashboards.md`. 권한 시험: `tests/e2e/p11-bi-e2e.mjs`.
