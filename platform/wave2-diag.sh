#!/usr/bin/env bash
# [폐기] 2026-07-21. DB 진단은 env-postgres-check.sh로 통합됐다.
# 이 스크립트는 docker exec로 컨테이너를 직접 봤으나, 정본이 호스트로 확정되며 오해를 유발한다.
echo "이 진단 스크립트는 폐기됐다. 다음을 사용한다."
echo "  bash env-postgres-check.sh"
exit 2
