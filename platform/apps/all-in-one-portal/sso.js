// All-in-One 포털에서 Keycloak Authorization Code + PKCE 로그인을 처리한다.
//
// 흐름 (SSO 리뷰 P1-6 반영):
// 1. 페이지 진입 시 prompt=none으로 기존 Keycloak 세션을 조용히 확인한다. 세션이 살아 있으면
//    사용자는 비밀번호를 다시 입력하지 않는다 — "한 번만 입력" 요구사항의 핵심.
// 2. 세션이 없으면(login_required) 조용히 실패하고 로그인 버튼만 노출한다.
// 3. 버튼을 누르면 그때 대화형 인증(prompt 없음)으로 진입한다.
// 4. 콜백에서 받은 code를 실제로 토큰으로 교환해 로그인 상태를 검증한다. 검증 없이 문구만 바꾸면
//    상태 표시가 사실과 달라질 수 있다.
const issuer = window.AX_OIDC_ISSUER ?? 'http://localhost:8081/realms/ax-enterprise';
const clientId = 'ax-platform-web';
const pendingKey = 'ax.platform.oidc.pending';
const silentAttemptKey = 'ax.platform.oidc.silent-attempted';
const CALLBACK_PARAMS = ['code', 'state', 'session_state', 'iss', 'error', 'error_description'];

function encodeBase64Url(bytes) {
  let text = '';
  bytes.forEach((byte) => { text += String.fromCharCode(byte); });
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function randomValue() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return encodeBase64Url(bytes);
}

async function challengeFor(verifier) {
  const bytes = new TextEncoder().encode(verifier);
  return encodeBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

function cleanCallbackUrl() {
  const url = new URL(window.location.href);
  CALLBACK_PARAMS.forEach((key) => url.searchParams.delete(key));
  window.history.replaceState({}, document.title, `${url.pathname}${url.search}${url.hash}`);
}

/** redirect_uri는 fragment를 포함할 수 없다 (RFC 6749 §3.1.2). */
function callbackUrl() {
  const url = new URL(window.location.href);
  CALLBACK_PARAMS.forEach((key) => url.searchParams.delete(key));
  url.hash = '';
  return url.toString();
}

async function authorize({ silent }) {
  const verifier = randomValue();
  const state = randomValue();
  sessionStorage.setItem(pendingKey, JSON.stringify({ verifier, state }));
  const url = new URL(`${issuer}/protocol/openid-connect/auth`);
  const params = {
    client_id: clientId,
    redirect_uri: callbackUrl(),
    response_type: 'code',
    // openid는 필수다. 없으면 Keycloak 26 userinfo가 insufficient_scope(403)를 반환하고
    // email·profile이 없으면 userinfo 응답에 email·name이 누락될 수 있다.
    scope: 'openid email profile ax-claims',
    code_challenge: await challengeFor(verifier),
    code_challenge_method: 'S256',
    state,
  };
  if (silent) params.prompt = 'none';
  url.search = new URLSearchParams(params).toString();
  window.location.assign(url);
}

async function exchangeCode(code, verifier) {
  const response = await fetch(`${issuer}/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      redirect_uri: callbackUrl(),
      code,
      code_verifier: verifier,
    }),
  });
  if (!response.ok) throw new Error('SSO 토큰을 발급하지 못했습니다.');
  const token = await response.json();
  if (!token.access_token) throw new Error('SSO access token이 없습니다.');
  return token.access_token;
}

async function readProfile(accessToken) {
  const response = await fetch(`${issuer}/protocol/openid-connect/userinfo`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) throw new Error('SSO 사용자 정보를 확인할 수 없습니다.');
  return response.json();
}

// 배포 전 임시 통일 계정도 이 역할로 전체 SSO가 된다(seed-portal-rbac.sh가 greeme에 portal-admin 부여).
const SUPER_ROLES = ['portal-admin', 'portal-master', 'portal-pmo'];

/**
 * SSO 권한 3-티어 판정.
 *  - 상위 역할(Admin/Master/PMO) → 전체 시스템 SSO.
 *  - 상위 역할 없이 등록 시스템이 2개 이상 → 그 등록 시스템에 한해 SSO.
 *  - 그 외(등록 0~1개) → 개별 시스템 계정 로그인.
 * entitled_systems 값은 'sys-<code>' 형태라 prefix를 벗겨 카드 data-sys와 맞춘다.
 */
function ssoSystemsFor(profile) {
  const roles = (profile.portal_roles || []).filter((r) => SUPER_ROLES.includes(r));
  const entitled = (profile.entitled_systems || []).map((s) => s.replace(/^sys-/, ''));
  if (roles.length > 0) return { tier: 1, mode: 'all', systems: null };
  if (entitled.length >= 2) return { tier: 2, mode: 'entitled', systems: entitled };
  return { tier: 3, mode: 'individual', systems: entitled };
}

/** 각 시스템 카드를 SSO 또는 개별 로그인으로 표시하고, 개별은 로그인 페이지로 링크를 바꾼다. */
function applyEntitlements(profile) {
  const decision = ssoSystemsFor(profile);
  const isSso = (code) =>
    decision.mode === 'all' || (decision.mode !== 'individual' && decision.systems.includes(code));
  document.querySelectorAll('.system-card[data-sys]').forEach((card) => {
    const code = card.getAttribute('data-sys');
    const badge = card.querySelector('[data-access]');
    if (isSso(code)) {
      card.setAttribute('href', card.getAttribute('data-home'));
      card.dataset.mode = 'sso';
      if (badge) { badge.textContent = 'SSO'; badge.className = 'access sso'; }
    } else {
      card.setAttribute('href', card.getAttribute('data-login'));
      card.dataset.mode = 'individual';
      if (badge) { badge.textContent = '개별 로그인'; badge.className = 'access individual'; }
    }
  });
  return decision;
}

function showSignedIn(label) {
  const userEl = document.querySelector('[data-sso-user]');
  if (userEl) { userEl.textContent = `● ${label}`; userEl.hidden = true; }
  const loginBtn = document.querySelector('[data-sso-login]');
  if (loginBtn) loginBtn.hidden = true;
}

/** 콜백 파라미터를 소비한다. 로그인에 성공하면 true, 콜백이 아니면 false. */
async function completeLogin() {
  const params = new URLSearchParams(window.location.search);
  const error = params.get('error');
  if (error) {
    cleanCallbackUrl();
    // silent 확인 실패는 정상 경로다. 사용자는 버튼으로 대화형 로그인을 시작하면 된다.
    if (error === 'login_required' || error === 'interaction_required') {
      // 로그인 필수 페이지(window.AX_REQUIRE_LOGIN)는 바로 대화형 로그인 화면으로 보낸다.
      if (window.AX_REQUIRE_LOGIN) await authorize({ silent: false });
      return false;
    }
    throw new Error(`SSO 로그인에 실패했습니다 (${error})`);
  }

  const code = params.get('code');
  if (!code) return false;

  const pending = JSON.parse(sessionStorage.getItem(pendingKey) || 'null');
  if (!pending || params.get('state') !== pending.state) {
    cleanCallbackUrl();
    throw new Error('SSO 로그인 상태를 확인할 수 없습니다.');
  }
  sessionStorage.removeItem(pendingKey);

  const accessToken = await exchangeCode(code, pending.verifier);
  // 같은 탭의 모듈 화면(hrp.html 등)이 API 호출에 쓰도록 공유한다. ponytail: 갱신(refresh) 없음, 만료 시 재로그인.
  sessionStorage.setItem('ax.platform.access_token', accessToken);
  window.AX_ACCESS_TOKEN = accessToken;
  window.dispatchEvent(new Event('ax:token'));
  const profile = await readProfile(accessToken);
  cleanCallbackUrl();
  const decision = applyEntitlements(profile);
  const sharedUser = {
    name: profile.name || profile.preferred_username || profile.email || '사용자',
    email: profile.email || '',
  };
  window.AX_USER = sharedUser;
  window.AX_LOGOUT = () => {
    sessionStorage.removeItem(pendingKey);
    sessionStorage.removeItem(silentAttemptKey);
    sessionStorage.removeItem('ax.platform.access_token');
  };
  // 전 모듈 공통 셸(ax-common.js)이 사용자 표시에 쓰도록 쿠키로 공유한다. 쿠키는 포트와 무관하게 localhost 전체에 공유된다.
  document.cookie = `ax_user=${encodeURIComponent(JSON.stringify(sharedUser))}; path=/; max-age=28800; SameSite=Lax`;
  const tierLabel = { 1: '전체 SSO', 2: '등록 시스템 SSO', 3: '개별 로그인' }[decision.tier];
  showSignedIn(profile.email ? `${profile.email} · ${tierLabel}` : `SSO 로그인됨 · ${tierLabel}`);
  return true;
}

/** 저장된 토큰이 30초 이상 남았는지. */
function tokenValid() {
  try {
    const t = sessionStorage.getItem('ax.platform.access_token');
    return !!t && JSON.parse(atob(t.split('.')[1].replaceAll('-', '+').replaceAll('_', '/'))).exp * 1000 > Date.now() + 30000;
  } catch { return false; }
}

document.addEventListener('DOMContentLoaded', async () => {
  const loginButton = document.querySelector('[data-sso-login]');
  const status = document.querySelector('[data-sso-status]');

  loginButton?.addEventListener('click', () => {
    sessionStorage.removeItem(silentAttemptKey);
    authorize({ silent: false }).catch((e) => { if (status) status.textContent = e.message; });
  });

  try {
    if (await completeLogin()) return;
    // 탭 첫 진입 또는 토큰 없음·만료 시 silent 재로그인. 60초 가드로 실패 시 리다이렉트 루프를 막는다.
    const last = Number(sessionStorage.getItem(silentAttemptKey)) || 0;
    if (!sessionStorage.getItem(silentAttemptKey) || (!tokenValid() && Date.now() - last > 60000)) {
      sessionStorage.setItem(silentAttemptKey, String(Date.now()));
      await authorize({ silent: true });
    }
  } catch (error) {
    if (status) status.textContent = error.message;
  }
});
