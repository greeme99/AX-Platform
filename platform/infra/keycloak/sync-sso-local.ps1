# Windows 환경에서 Keycloak 웹 클라이언트, OIDC 표준 스코프, RBAC 역할·그룹 및 개발자 통합 계정을 멱등 동기화하는 스크립트다.
$ErrorActionPreference = 'Stop'

$kc = if ($env:KEYCLOAK_BASE) { $env:KEYCLOAK_BASE.TrimEnd('/') } else { 'http://localhost:8081' }
$realm = if ($env:KEYCLOAK_REALM) { $env:KEYCLOAK_REALM } else { 'ax-enterprise' }
$admin = if ($env:KEYCLOAK_ADMIN) { $env:KEYCLOAK_ADMIN } else { 'admin' }
$adminPw = if ($env:KEYCLOAK_ADMIN_PASSWORD) { $env:KEYCLOAK_ADMIN_PASSWORD } else { 'admin' }

# 1. Quarkus HTTP 기동 완료 대기 (TCP :8081 오픈 직후 connection reset 방지)
$ready = $false
for ($i = 1; $i -le 45; $i++) {
  try {
    $resp = Invoke-WebRequest -Uri "$kc/realms/$realm/.well-known/openid-configuration" -TimeoutSec 5 -UseBasicParsing
    if ($resp.StatusCode -eq 200) { $ready = $true; break }
  } catch {}
  Start-Sleep -Seconds 2
}
if (-not $ready) { throw "Keycloak OIDC HTTP endpoint not ready at $kc" }

# 2. Admin 토큰 발급 (설정 계정 우선, 실패 시 기본 admin/admin 폴백)
$token = $null
$credPairs = @(@($admin, $adminPw))
if ($admin -ne 'admin' -or $adminPw -ne 'admin') {
  $credPairs += ,@('admin', 'admin')
}
for ($i = 1; $i -le 5; $i++) {
  foreach ($pair in $credPairs) {
    try {
      $tokenResp = Invoke-RestMethod -Method Post -Uri "$kc/realms/master/protocol/openid-connect/token" -Body @{
        client_id  = 'admin-cli'
        username   = $pair[0]
        password   = $pair[1]
        grant_type = 'password'
      } -TimeoutSec 20
      if ($tokenResp.access_token) { $token = $tokenResp.access_token; break }
    } catch {}
  }
  if ($token) { break }
  if ($i -eq 5) { throw 'Keycloak admin token request failed for configured and fallback credentials' }
  Start-Sleep -Seconds 2
}
if (-not $token) { throw 'Keycloak admin token missing' }
$headers = @{ Authorization = "Bearer $token"; 'Content-Type' = 'application/json' }

function Invoke-KcPost([string]$Path, [string]$Body) {
  try {
    Invoke-RestMethod -Method Post -Headers $headers -Uri "$kc/admin/realms/$realm$Path" -Body $Body -TimeoutSec 20 | Out-Null
    return 201
  } catch {
    if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }
    throw
  }
}

# PS 5.1 에서 빈 JSON 배열([]) 이 $null 로 역직렬화되어 @($null) 길이가 1 이 되는 문제를 방지한다.
function Get-KcList([string]$Path) {
  $res = Invoke-RestMethod -Headers $headers -Uri "$kc/admin/realms/$realm$Path" -TimeoutSec 20
  @($res | Where-Object { $null -ne $_ })
}

# 3. 표준 OIDC Client Scope(email, profile, roles, web-origins) 멱등 보장
$standardScopes = @(
  @{
    name = 'email'
    description = 'OpenID Connect built-in scope: email'
    protocol = 'openid-connect'
    attributes = @{ 'include.in.token.scope' = 'true'; 'display.on.consent.screen' = 'true' }
    protocolMappers = @(
      @{
        name = 'email'
        protocol = 'openid-connect'
        protocolMapper = 'oidc-usermodel-property-mapper'
        consentRequired = $false
        config = @{
          'user.attribute' = 'email'
          'claim.name' = 'email'
          'jsonType.label' = 'String'
          'id.token.claim' = 'true'
          'access.token.claim' = 'true'
          'userinfo.token.claim' = 'true'
        }
      },
      @{
        name = 'email verified'
        protocol = 'openid-connect'
        protocolMapper = 'oidc-usermodel-property-mapper'
        consentRequired = $false
        config = @{
          'user.attribute' = 'emailVerified'
          'claim.name' = 'email_verified'
          'jsonType.label' = 'boolean'
          'id.token.claim' = 'true'
          'access.token.claim' = 'true'
          'userinfo.token.claim' = 'true'
        }
      }
    )
  },
  @{
    name = 'profile'
    description = 'OpenID Connect built-in scope: profile'
    protocol = 'openid-connect'
    attributes = @{ 'include.in.token.scope' = 'true'; 'display.on.consent.screen' = 'true' }
    protocolMappers = @(
      @{
        name = 'username'
        protocol = 'openid-connect'
        protocolMapper = 'oidc-usermodel-property-mapper'
        consentRequired = $false
        config = @{
          'user.attribute' = 'username'
          'claim.name' = 'preferred_username'
          'jsonType.label' = 'String'
          'id.token.claim' = 'true'
          'access.token.claim' = 'true'
          'userinfo.token.claim' = 'true'
        }
      },
      @{
        name = 'full name'
        protocol = 'openid-connect'
        protocolMapper = 'oidc-full-name-mapper'
        consentRequired = $false
        config = @{
          'id.token.claim' = 'true'
          'access.token.claim' = 'true'
          'userinfo.token.claim' = 'true'
        }
      },
      @{
        name = 'given name'
        protocol = 'openid-connect'
        protocolMapper = 'oidc-usermodel-property-mapper'
        consentRequired = $false
        config = @{
          'user.attribute' = 'firstName'
          'claim.name' = 'given_name'
          'jsonType.label' = 'String'
          'id.token.claim' = 'true'
          'access.token.claim' = 'true'
          'userinfo.token.claim' = 'true'
        }
      },
      @{
        name = 'family name'
        protocol = 'openid-connect'
        protocolMapper = 'oidc-usermodel-property-mapper'
        consentRequired = $false
        config = @{
          'user.attribute' = 'lastName'
          'claim.name' = 'family_name'
          'jsonType.label' = 'String'
          'id.token.claim' = 'true'
          'access.token.claim' = 'true'
          'userinfo.token.claim' = 'true'
        }
      }
    )
  },
  @{
    name = 'roles'
    description = 'OpenID Connect scope for add user roles to the access token'
    protocol = 'openid-connect'
    attributes = @{ 'include.in.token.scope' = 'false'; 'display.on.consent.screen' = 'true' }
    protocolMappers = @(
      @{
        name = 'realm roles'
        protocol = 'openid-connect'
        protocolMapper = 'oidc-usermodel-realm-role-mapper'
        consentRequired = $false
        config = @{
          'claim.name' = 'realm_access.roles'
          'multivalued' = 'true'
          'jsonType.label' = 'String'
          'access.token.claim' = 'true'
        }
      }
    )
  },
  @{
    name = 'web-origins'
    description = 'OpenID Connect scope for add allowed web origins to the access token'
    protocol = 'openid-connect'
    attributes = @{ 'include.in.token.scope' = 'false'; 'display.on.consent.screen' = 'false' }
    protocolMappers = @(
      @{
        name = 'allowed web origins'
        protocol = 'openid-connect'
        protocolMapper = 'oidc-allowed-origins-mapper'
        consentRequired = $false
        config = @{}
      }
    )
  }
)

foreach ($sc in $standardScopes) {
  $code = Invoke-KcPost '/client-scopes' ($sc | ConvertTo-Json -Depth 10)
  if ($code -notin @(201, 409)) { throw "Failed ensuring client scope $($sc.name) ($code)" }
}

$scopes = Invoke-RestMethod -Headers $headers -Uri "$kc/admin/realms/$realm/client-scopes" -TimeoutSec 20
$scopeMap = @{}
foreach ($s in $scopes) { $scopeMap[$s.name] = $s.id }

foreach ($defScope in @('email', 'profile', 'roles', 'web-origins', 'ax-claims')) {
  if ($scopeMap.ContainsKey($defScope)) {
    try { Invoke-RestMethod -Method Put -Headers $headers -Uri "$kc/admin/realms/$realm/default-default-client-scopes/$($scopeMap[$defScope])" -TimeoutSec 20 | Out-Null } catch {}
  }
}

$webClients = @(
  @{ id = 'ax-platform-web'; origin = 'http://localhost:3010' },
  @{ id = 'ax-mes-web';      origin = 'http://localhost:3000' },
  @{ id = 'ax-erp-web';      origin = 'http://localhost:5183' },
  @{ id = 'ax-rnd-web';      origin = 'http://localhost:3007' },
  @{ id = 'ax-plm-web';      origin = 'http://localhost:3001' },
  @{ id = 'ax-wms-web';      origin = 'http://localhost:3002' },
  @{ id = 'ax-crm-web';      origin = 'http://localhost:3003' },
  @{ id = 'ax-qms-web';      origin = 'http://localhost:3004' },
  @{ id = 'ax-ppmrp-web';    origin = 'http://localhost:3006' },
  @{ id = 'ax-eis-web';      origin = 'http://localhost:3008' },
  @{ id = 'ax-scm-web';      origin = 'http://localhost:3009' }
)

$requiredScopes = @('ax-claims', 'email', 'profile', 'roles', 'web-origins')

foreach ($wc in $webClients) {
  $cid = $wc.id
  $origin = $wc.origin
  $found = @(Get-KcList "/clients?clientId=$cid")
  if ($found.Count -eq 0) {
    $createObj = @{
      clientId                  = $cid
      enabled                   = $true
      publicClient              = $true
      standardFlowEnabled       = $true
      directAccessGrantsEnabled = ($cid -eq 'ax-platform-web')
      implicitFlowEnabled       = $false
      serviceAccountsEnabled    = $false
      protocol                  = 'openid-connect'
      redirectUris              = @("$origin/*", "$origin/")
      webOrigins                = @($origin, '+')
      attributes                = @{
        'pkce.code.challenge.method' = 'S256'
        'post.logout.redirect.uris'  = '+'
      }
    }
    $code = Invoke-KcPost '/clients' ($createObj | ConvertTo-Json -Depth 10)
    if ($code -notin @(201, 409)) { throw "Failed creating client $cid ($code)" }
    $found = @(Get-KcList "/clients?clientId=$cid")
  }
  $uuid = $found[0].id
  if (-not $uuid) { throw "Client UUID missing for $cid" }
  $cur = Invoke-RestMethod -Headers $headers -Uri "$kc/admin/realms/$realm/clients/$uuid" -TimeoutSec 20
  $mergedScopes = @($cur.defaultClientScopes | Where-Object { $scopeMap.ContainsKey($_) })
  foreach ($s in $requiredScopes) {
    if ($scopeMap.ContainsKey($s) -and ($mergedScopes -notcontains $s)) { $mergedScopes += $s }
  }
  $cur.enabled = $true
  $cur.publicClient = $true
  $cur.standardFlowEnabled = $true
  $cur.directAccessGrantsEnabled = ($cid -eq 'ax-platform-web')
  $cur.redirectUris = @("$origin/*", "$origin/")
  if ($cid -eq 'ax-platform-web') {
    $cur.redirectUris = @('http://localhost:3010/*', 'http://localhost:3010/', 'http://127.0.0.1:3010/*', 'http://127.0.0.1:3010/')
    $cur.webOrigins = @('http://localhost:3010', 'http://127.0.0.1:3010', '+')
  } elseif ($cid -eq 'ax-erp-web') {
    $cur.redirectUris = @(
      'http://localhost:5183/*', 'http://localhost:5183/', 'http://127.0.0.1:5183/*',
      'http://localhost:8000/*', 'http://localhost:8000/', 'http://127.0.0.1:8000/*'
    )
    $cur.webOrigins = @('http://localhost:5183', 'http://127.0.0.1:5183', 'http://localhost:8000', 'http://127.0.0.1:8000', '+')
  } else {
    $cur.webOrigins = @($origin, '+')
  }
  $cur.defaultClientScopes = $mergedScopes
  if (-not $cur.attributes) { $cur | Add-Member -NotePropertyName attributes -NotePropertyValue ([pscustomobject]@{}) -Force }
  $cur.attributes | Add-Member -NotePropertyName 'pkce.code.challenge.method' -NotePropertyValue 'S256' -Force
  $cur.attributes | Add-Member -NotePropertyName 'post.logout.redirect.uris' -NotePropertyValue '+' -Force
  Invoke-RestMethod -Method Put -Headers $headers -Uri "$kc/admin/realms/$realm/clients/$uuid" -Body ($cur | ConvertTo-Json -Depth 20) -TimeoutSec 20 | Out-Null

  foreach ($s in $requiredScopes) {
    if ($scopeMap.ContainsKey($s)) {
      try { Invoke-RestMethod -Method Put -Headers $headers -Uri "$kc/admin/realms/$realm/clients/$uuid/default-client-scopes/$($scopeMap[$s])" -TimeoutSec 20 | Out-Null } catch {}
    }
  }

  $mappers = @(
    '{"name":"ax-sub","protocol":"openid-connect","protocolMapper":"oidc-usermodel-property-mapper","config":{"user.attribute":"id","claim.name":"sub","jsonType.label":"String","access.token.claim":"true","id.token.claim":"true","userinfo.token.claim":"true"}}',
    '{"name":"ax-email","protocol":"openid-connect","protocolMapper":"oidc-usermodel-property-mapper","config":{"user.attribute":"email","claim.name":"email","jsonType.label":"String","access.token.claim":"true","id.token.claim":"true","userinfo.token.claim":"true"}}'
  )
  if ($cid -eq 'ax-platform-web') {
    $mappers += '{"name":"entitled-systems","protocol":"openid-connect","protocolMapper":"oidc-group-membership-mapper","config":{"claim.name":"entitled_systems","full.path":"false","id.token.claim":"true","access.token.claim":"true","userinfo.token.claim":"true"}}'
  }
  if ($cid -in @('ax-platform-web', 'ax-mes-web')) {
    $mappers += '{"name":"portal-roles","protocol":"openid-connect","protocolMapper":"oidc-usermodel-realm-role-mapper","config":{"claim.name":"portal_roles","multivalued":"true","jsonType.label":"String","id.token.claim":"true","access.token.claim":"true","userinfo.token.claim":"true"}}'
  }
  foreach ($m in $mappers) { [void](Invoke-KcPost "/clients/$uuid/protocol-mappers/models" $m) }
}

foreach ($role in @('portal-admin', 'portal-master', 'portal-pmo')) {
  [void](Invoke-KcPost '/roles' "{`"name`":`"$role`",`"description`":`"AX Portal SSO`"}")
}
foreach ($sys in @('mes', 'plm', 'wms', 'qms', 'crm', 'ppmrp', 'scm', 'erp', 'rnd', 'eis', 'hrp', 'imp', 'amp')) {
  [void](Invoke-KcPost '/groups' "{`"name`":`"sys-$sys`"}")
}

$devUser = $env:AX_DEV_USER
$devPw = $env:AX_DEV_PASSWORD
$devEmail = if ($env:AX_DEV_EMAIL) { $env:AX_DEV_EMAIL } elseif ($devUser) { "$devUser@ax.local" } else { '' }

if ($devUser -and $devPw -and $devEmail) {
  $uList = @(Get-KcList "/users?username=$devUser&exact=true")
  if ($uList.Count -eq 0) {
    $uList = @(Get-KcList "/users?email=$devEmail&exact=true")
  }
  if ($uList.Count -gt 0 -and $uList[0].username -ne $devUser) {
    Invoke-RestMethod -Method Delete -Headers $headers -Uri "$kc/admin/realms/$realm/users/$($uList[0].id)" -TimeoutSec 20 | Out-Null
    $uList = @()
  }
  if ($uList.Count -eq 0) {
    $uBody = @{ username = $devUser; email = $devEmail; emailVerified = $true; enabled = $true; firstName = 'AX'; lastName = 'Admin'; requiredActions = @() } | ConvertTo-Json
    [void](Invoke-KcPost '/users' $uBody)
    $uList = @(Get-KcList "/users?username=$devUser&exact=true")
  } else {
    $uBody = @{ email = $devEmail; emailVerified = $true; enabled = $true; firstName = 'AX'; lastName = 'Admin'; requiredActions = @() } | ConvertTo-Json
    Invoke-RestMethod -Method Put -Headers $headers -Uri "$kc/admin/realms/$realm/users/$($uList[0].id)" -Body $uBody -TimeoutSec 20 | Out-Null
  }
  if ($uList.Count -gt 0) {
    $uid = $uList[0].id
    $pwBody = @{ type = 'password'; value = $devPw; temporary = $false } | ConvertTo-Json
    Invoke-RestMethod -Method Put -Headers $headers -Uri "$kc/admin/realms/$realm/users/$uid/reset-password" -Body $pwBody -TimeoutSec 20 | Out-Null
    foreach ($rName in @('portal-admin', 'mes:admin', 'platform:admin')) {
      try {
        $roleObj = Invoke-RestMethod -Headers $headers -Uri "$kc/admin/realms/$realm/roles/$rName" -TimeoutSec 20
        [void](Invoke-KcPost "/users/$uid/role-mappings/realm" ("[{`"id`":`"$($roleObj.id)`",`"name`":`"$($roleObj.name)`"}]"))
      } catch {}
    }
  }

  # ERP · R&D 도메인 DB 활성 사용자 프로젝션 동기화 (best-effort)
  $wsRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..\..')).Path
  $erpDir = Join-Path $wsRoot 'AX-ERP\prototype'
  if (Test-Path (Join-Path $erpDir 'app\auth.py')) {
    $py = Join-Path $erpDir '.venv\Scripts\python.exe'
    if (-not (Test-Path $py)) { $py = 'python' }
    $pyCode = @"
import os, sys
sys.path.insert(0, r'$erpDir')
from app.database import get_conn, run, one
from app.auth import hash_password
email, pw, name = sys.argv[1], sys.argv[2], sys.argv[3]
conn = get_conn()
try:
    cols = {r['name'] for r in run(conn, 'PRAGMA table_info(app_user)').mappings().fetchall()}
except Exception:
    cols = set()
has_active = 'is_active' in cols
def upsert_erp_user(conn, email, pw, name, role_name, has_active):
    u = one(run(conn, 'SELECT user_id FROM app_user WHERE LOWER(email)=LOWER(?)', (email,)))
    h = hash_password(pw)
    if u:
        uid = u['user_id']
        run(conn, 'UPDATE app_user SET password_hash=?%s WHERE user_id=?' % (', is_active=1' if has_active else ''), (h, uid))
    elif has_active:
        run(conn, 'INSERT INTO app_user (name, email, password_hash, is_active) VALUES (?,?,?,1)', (name, email, h))
        uid = one(run(conn, 'SELECT user_id FROM app_user WHERE LOWER(email)=LOWER(?)', (email,)))['user_id']
    else:
        run(conn, 'INSERT INTO app_user (name, email, password_hash) VALUES (?,?,?)', (name, email, h))
        uid = one(run(conn, 'SELECT user_id FROM app_user WHERE LOWER(email)=LOWER(?)', (email,)))['user_id']
    role = one(run(conn, 'SELECT role_id FROM role WHERE name=?', (role_name,)))
    if role:
        existing_ur = one(run(conn, 'SELECT 1 AS ok FROM user_role WHERE user_id=? AND role_id=?', (uid, role['role_id'])))
        if not existing_ur:
            run(conn, 'INSERT INTO user_role (user_id, role_id) VALUES (?,?)', (uid, role['role_id']))

upsert_erp_user(conn, email, pw, name, '관리자', has_active)
upsert_erp_user(conn, 'dev.admin@ax.local', pw, 'AX 개발관리자', '관리자', has_active)
upsert_erp_user(conn, 'dev.operator@ax.local', pw, 'AX 현장작업자', '생산담당', has_active)
conn.commit(); conn.close()
print('erp-db-ok')
"@
    try { & $py -c $pyCode $devEmail $devPw $devUser 2>$null | Out-Null } catch {}
  }

  $rndApi = Join-Path $wsRoot 'AX-R&D\apps\api'
  if (Test-Path (Join-Path $rndApi 'node_modules\@prisma\client')) {
    $env:AX_SYNC_EMAIL = $devEmail
    $env:AX_SYNC_PW = $devPw
    $env:AX_SYNC_NAME = $devUser
    $envFile = Join-Path $rndApi '.env'
    if ((-not $env:DATABASE_URL) -and (Test-Path $envFile)) {
      Get-Content $envFile | ForEach-Object {
        if ($_ -match '^DATABASE_URL=(.+)$') {
          $env:DATABASE_URL = $Matches[1].Trim().Trim('"').Trim("'")
        }
      }
    }
    if ($env:DATABASE_URL) {
      $nodeCode = @'
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
(async () => {
  const prisma = new PrismaClient();
  const passwordHash = await bcrypt.hash(process.env.AX_SYNC_PW, 12);
  await prisma.user.upsert({
    where: { email: process.env.AX_SYNC_EMAIL },
    update: { passwordHash, isActive: true, role: 'ADMIN' },
    create: {
      email: process.env.AX_SYNC_EMAIL,
      name: process.env.AX_SYNC_NAME,
      role: 'ADMIN',
      deptCode: 'PLATFORM',
      companyCode: 'DY',
      passwordHash,
      isActive: true,
    },
  });
  await prisma.$disconnect();
})().catch(() => process.exit(0));
'@
      Push-Location $rndApi
      try { node -e $nodeCode 2>$null | Out-Null } catch {}
      Pop-Location
    }
  }
}

Write-Output 'Keycloak SSO client & role sync completed.'
