#!/usr/bin/env bash
# 전사 대시보드 UI 컴포넌트를 각 업무 시스템으로 배포한다 (2026-07-31 룩앤필 통일).
#
# SSOT는 packages/design-system/src/components/Dashboard.tsx 하나다. 9개 시스템은 저장소와
# 빌드 스택(Tailwind v3/v4, Next.js/Vite)이 갈려 있어 npm 링크로 묶을 수 없으므로 파일을 복사한다.
# 사본 상단에 "자동 생성" 배너를 붙여 직접 수정을 막고, --check로 드리프트를 검사한다.
#
# 사용법
#   ./sync-dashboard-ui.sh          사본 갱신
#   ./sync-dashboard-ui.sh --check  사본이 SSOT와 다르면 1로 종료 (CI용)
set -euo pipefail

PLATFORM_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKSPACE_DIR="$(cd "$PLATFORM_DIR/../.." && pwd)"
SOURCE="$PLATFORM_DIR/packages/design-system/src/components/Dashboard.tsx"

[ -f "$SOURCE" ] || { echo "SSOT를 찾을 수 없습니다. $SOURCE"; exit 1; }

# 대상 경로. 각 시스템에서 대시보드 화면이 import 하는 위치다.
TARGETS=(
  "$WORKSPACE_DIR/AX-MES/mes-portal/src/components/ax-dashboard.tsx"
  "$WORKSPACE_DIR/AX-ERP/prototype/frontend/src/components/ax-dashboard.tsx"
  "$WORKSPACE_DIR/AX-R&D/apps/web/src/components/ax-dashboard.tsx"
  "$WORKSPACE_DIR/AX-SCM/apps/web/components/ax-dashboard.tsx"
  "$WORKSPACE_DIR/AX-PP_MRP/src/components/ax-dashboard.tsx"
  "$PLATFORM_DIR/apps/crm-web/app/components/ax-dashboard.tsx"
  "$PLATFORM_DIR/apps/qms-web/app/components/ax-dashboard.tsx"
  "$PLATFORM_DIR/apps/plm-web/app/components/ax-dashboard.tsx"
  "$PLATFORM_DIR/apps/wms-web/app/components/ax-dashboard.tsx"
)

BANNER='// 이 파일은 자동 생성된 사본이다. 직접 수정하지 말 것.
// SSOT: AX-Platform/platform/packages/design-system/src/components/Dashboard.tsx
// 갱신: AX-Platform/platform/sync-dashboard-ui.sh
'

render() { printf '%s\n' "$BANNER"; cat "$SOURCE"; }

CHECK_ONLY=0
[ "${1:-}" = "--check" ] && CHECK_ONLY=1

drift=0
for target in "${TARGETS[@]}"; do
  label="${target#"$WORKSPACE_DIR"/}"
  if [ "$CHECK_ONLY" = 1 ]; then
    if [ ! -f "$target" ] || ! diff -q <(render) "$target" >/dev/null 2>&1; then
      echo "드리프트. $label"
      drift=1
    fi
    continue
  fi
  mkdir -p "$(dirname "$target")"
  render > "$target"
  echo "갱신 완료. $label"
done

if [ "$CHECK_ONLY" = 1 ]; then
  [ "$drift" = 0 ] && echo "모든 사본이 SSOT와 일치합니다."
  exit "$drift"
fi
