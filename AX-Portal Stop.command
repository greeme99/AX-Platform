#!/usr/bin/env bash
# AX-Portal Stop · 런처가 띄운 프런트/포털 프로세스를 종료한다 (역순 원칙).
# Keycloak(docker)은 데이터 정본이므로 기본 유지. 함께 내리려면 AX_STOP_KEYCLOAK=1.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG="$ROOT/.ax-portal-logs"; PIDS="$LOG/pids.txt"

if [ -f "$PIDS" ]; then
  while read -r pid; do
    [ -n "$pid" ] && kill "$pid" 2>/dev/null && echo "종료 PID $pid"
  done < "$PIDS"
  : > "$PIDS"
fi

# nohup으로 띄운 dev 서버는 자식 프로세스를 남기므로 포트 기준으로도 반드시 정리한다.
# ERP API(8000)와 R&D API(4080)도 함께 내린다.
echo "포트 기준 정리"
for p in 3000 3001 3002 3003 3004 3006 3007 3009 5183 3010 8000 4080 4090; do
  pids=$(lsof -ti tcp:"$p" 2>/dev/null || true)
  if [ -n "$pids" ]; then
    echo "$pids" | xargs kill 2>/dev/null || true
    echo "  포트 $p 정리"
  fi
done
echo "프런트/포털/API 종료 완료."

if [ "${AX_STOP_KEYCLOAK:-0}" = "1" ] && command -v docker >/dev/null; then
  ( cd "$ROOT/AX-Platform/platform/infra/keycloak" && docker compose down ) && echo "Keycloak 종료."
else
  echo "Keycloak은 유지(데이터 정본). 함께 내리려면 AX_STOP_KEYCLOAK=1 로 재실행."
fi
if [ -t 0 ]; then echo; read -r -p "엔터로 창을 닫습니다. " _; fi
exit 0
