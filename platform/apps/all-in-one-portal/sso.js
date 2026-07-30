// All-in-One 포털에서 Keycloak Authorization Code + PKCE 로그인을 처리한다.
const issuer = 'http://localhost:8081/realms/ax-enterprise';
const clientId = 'ax-platform-web';
const pendingKey = 'ax.platform.oidc.pending';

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
  ['code', 'state', 'session_state', 'iss', 'error', 'error_description'].forEach((key) => url.searchParams.delete(key));
  window.history.replaceState({}, document.title, `${url.pathname}${url.search}${url.hash}`);
}

function callbackUrl() {
  const url = new URL(window.location.href);
  ['code', 'state', 'session_state', 'iss', 'error', 'error_description'].forEach((key) => url.searchParams.delete(key));
  return url.toString();
}

async function beginLogin() {
  const verifier = randomValue();
  const state = randomValue();
  sessionStorage.setItem(pendingKey, JSON.stringify({ verifier, state }));
  const authorize = new URL(`${issuer}/protocol/openid-connect/auth`);
  authorize.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: callbackUrl(),
    response_type: 'code',
    scope: 'ax-claims',
    code_challenge: await challengeFor(verifier),
    code_challenge_method: 'S256',
    state,
    prompt: 'login',
  }).toString();
  window.location.assign(authorize);
}

async function completeLogin() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  if (!code) return false;
  const pending = JSON.parse(sessionStorage.getItem(pendingKey) || 'null');
  if (!pending || params.get('state') !== pending.state) throw new Error('SSO 로그인 상태를 확인할 수 없습니다.');
  sessionStorage.removeItem(pendingKey);
  document.querySelector('[data-sso-user]').textContent = '● AX Platform SSO 로그인됨';
  document.querySelector('[data-sso-login]').hidden = true;
  cleanCallbackUrl();
  return true;
}

document.addEventListener('DOMContentLoaded', async () => {
  const loginButton = document.querySelector('[data-sso-login]');
  const status = document.querySelector('[data-sso-status]');
  loginButton?.addEventListener('click', () => { beginLogin().catch((error) => { status.textContent = error.message; }); });
  try {
    await completeLogin();
  } catch (error) {
    status.textContent = error.message;
    cleanCallbackUrl();
  }
});
