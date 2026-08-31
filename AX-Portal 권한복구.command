#!/usr/bin/env bash
# AX-Portal 실행 권한 복구 — "적절한 접근 권한이 없기 때문에 실행할 수 없습니다" 가 뜰 때 실행한다.
#
# 원인: 스크립트 파일을 편집하면 실행 비트(+x)가 떨어질 수 있다. macOS Finder는 +x가 없는 .command를
# 실행하지 못하고 위 메시지를 낸다. 인터넷/외부에서 받은 파일이면 quarantine 속성도 걸린다.
#
# 이 파일 자체가 실행되지 않으면 터미널에서 아래 한 줄을 실행한다.
#   bash "$(dirname "$0")/AX-Portal 권한복구.command"
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "════════════════════════════════════════════"
echo "  AX-Portal 실행 권한 복구"
echo "════════════════════════════════════════════"

fix(){
  local f="$1"
  [ -e "$f" ] || return 0
  chmod +x "$f" 2>/dev/null && printf "  ✔ %s\n" "${f#$HERE/}"
  # 다운로드 표식이 있으면 제거(있을 때만 동작).
  xattr -d com.apple.quarantine "$f" 2>/dev/null || true
}

echo "▸ 실행 파일(.command)"
for f in "$HERE"/*.command; do fix "$f"; done

echo "▸ 시드·점검 스크립트(.sh)"
for f in "$HERE"/platform/infra/keycloak/*.sh "$HERE"/platform/*.sh; do fix "$f"; done

echo
echo "완료. 이제 'AX-Portal Fix SSO.command' 와 'AX-Portal Launch.command' 를 더블클릭할 수 있다."
echo "════════════════════════════════════════════"
if [ -t 0 ]; then echo; read -r -p "엔터로 창을 닫습니다. " _; fi
exit 0
