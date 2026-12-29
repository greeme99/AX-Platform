#!/usr/bin/env bash
# 배포 전 임시 통일 계정 주입 — 멱등. 비밀번호는 AX_TEMP_PASSWORD 환경변수로 전달.
#
# 왜 필요한가: ERP·R&D는 Keycloak에서 검증된 email이 **자기 DB에 이미 있는 활성 사용자**와 일치할
# 때만 도메인 세션을 발급한다(계정 SoR를 Keycloak으로 옮기지 않는다는 설계 결정). 따라서 SSO 인증에
# 성공해도 앱 DB에 계정이 없으면 403("접근 권한이 없습니다")이 난다.
#
# 2026-07-31 수정: 이전 버전은 .env를 읽지 않아 DATABASE_URL이 비었고, R&D 주입이 항상 조용히
# 실패했다. 이제 .env를 로드하고 건너뛴 이유를 반드시 출력한다.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
ID="${AX_TEMP_USER:-greeme}"
PW="${AX_TEMP_PASSWORD:?Set AX_TEMP_PASSWORD}"
EMAIL="${AX_TEMP_EMAIL:-greeme@ax.local}"
ok(){   printf "  \033[0;32m✔\033[0m %s\n" "$1"; }
skip(){ printf "  \033[0;33m—\033[0m %s\n" "$1"; }
bad(){  printf "  \033[0;31mx\033[0m %s\n" "$1"; }

# .env 파일에서 KEY=VALUE 를 현재 셸로 로드한다(주석/따옴표 처리).
load_env(){
  [ -f "$1" ] || return 1
  while IFS= read -r line; do
    case "$line" in ''|'#'*) continue;; esac
    key="${line%%=*}"; val="${line#*=}"
    key="$(printf '%s' "$key" | tr -d ' ')"
    val="${val%\"}"; val="${val#\"}"; val="${val%\'}"; val="${val#\'}"
    [ -n "$key" ] && export "$key=$val"
  done < "$1"
  return 0
}

echo "임시 통일 계정 주입: $ID ($EMAIL)"

# ── ERP (FastAPI + SQLite/Postgres, 자체 해시) ──────────────────────────────
ERP="$ROOT/AX-ERP/prototype"
if [ ! -f "$ERP/app/auth.py" ]; then
  bad "ERP 경로를 찾을 수 없다: $ERP"
else
  PY="python3"; [ -x "$ERP/.venv/bin/python" ] && PY="$ERP/.venv/bin/python"
  ERP_OUT=$(ERP_DIR="$ERP" "$PY" - "$EMAIL" "$PW" "$ID" 2>&1 <<'PYEOF'
import os, sys
sys.path.insert(0, os.environ["ERP_DIR"])
from app.database import get_conn, run, one
from app.auth import hash_password
email, pw, name = sys.argv[1], sys.argv[2], sys.argv[3]
conn = get_conn()
try:
    cols = {r["name"] for r in run(conn, "PRAGMA table_info(app_user)").mappings().fetchall()}
except Exception:
    cols = set()
has_active = "is_active" in cols
u = one(run(conn, "SELECT user_id FROM app_user WHERE email=?", (email,)))
h = hash_password(pw)
if u:
    run(conn, "UPDATE app_user SET password_hash=?%s WHERE email=?" % (", is_active=1" if has_active else ""), (h, email))
    action = "갱신"
elif has_active:
    run(conn, "INSERT INTO app_user (name, email, password_hash, is_active) VALUES (?,?,?,1)", (name, email, h))
    action = "생성"
else:
    run(conn, "INSERT INTO app_user (name, email, password_hash) VALUES (?,?,?)", (name, email, h))
    action = "생성"
conn.commit(); conn.close()
print(f"erp-ok {action}")
PYEOF
  )
  if printf '%s' "$ERP_OUT" | grep -q erp-ok; then
    ok "ERP app_user $EMAIL ($(printf '%s' "$ERP_OUT" | awk '/erp-ok/{print $2}'))"
  else
    bad "ERP 주입 실패:"; printf '%s\n' "$ERP_OUT" | tail -4 | sed 's/^/      /'
    if printf '%s' "$ERP_OUT" | grep -q "No module named"; then
      printf "      해결: cd '%s' && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt\n" "$ERP"
    fi
  fi
fi

# ── R&D (NestJS + Prisma/Postgres, bcrypt) ──────────────────────────────────
RND="$ROOT/AX-R&D"
RND_API="$RND/apps/api"
if [ ! -d "$RND_API/node_modules/@prisma/client" ]; then
  bad "R&D 건너뜀: @prisma/client 미설치. 'cd $RND && pnpm install' 후 재실행."
else
  # Nest는 ConfigModule로 .env를 읽지만 이 스크립트는 직접 로드해야 한다.
  load_env "$RND_API/.env" || load_env "$RND/.env" || true
  if [ -z "${DATABASE_URL:-}" ]; then
    bad "R&D 건너뜀: DATABASE_URL 없음. $RND_API/.env 를 확인한다."
  else
    RND_OUT=$( cd "$RND_API" && AX_EMAIL="$EMAIL" AX_PW="$PW" AX_NAME="$ID" DATABASE_URL="$DATABASE_URL" node - 2>&1 <<'NODEEOF'
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
(async () => {
  const prisma = new PrismaClient();
  const passwordHash = await bcrypt.hash(process.env.AX_PW, 12);
  const user = await prisma.user.upsert({
    where: { email: process.env.AX_EMAIL },
    update: { passwordHash, isActive: true, role: 'ADMIN' },
    create: { email: process.env.AX_EMAIL, name: process.env.AX_NAME, role: 'ADMIN',
              deptCode: 'PLATFORM', companyCode: 'DY', passwordHash, isActive: true },
  });
  await prisma.$disconnect();
  console.log('rnd-ok', user.email, 'active=' + user.isActive);
})().catch((e) => { console.error(String(e && e.message ? e.message : e)); process.exit(1); });
NODEEOF
    )
    if printf '%s' "$RND_OUT" | grep -q rnd-ok; then
      ok "R&D user $(printf '%s' "$RND_OUT" | awk '/rnd-ok/{print $2, $3}')"
    else
      bad "R&D 주입 실패 (Postgres 기동/마이그레이션 확인):"
      printf '%s\n' "$RND_OUT" | head -4 | sed 's/^/      /'
    fi
  fi
fi

echo "완료. SSO 인증 후 각 앱은 이 이메일($EMAIL)로 도메인 세션을 발급한다."
