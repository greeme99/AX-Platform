// AX-HRP API 호출 공통 래퍼(Bearer 토큰, RFC 7807 Problem 응답 처리)를 제공한다.
const HRP_API = 'http://localhost:4130/api/v1/hrp';

async function hrpFetch(path, options = {}) {
  let response;
  try { response = await fetch(HRP_API + path, {
    ...options,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${window.AX_ACCESS_TOKEN || ''}`, ...(options.headers || {}) }
  }); } catch (_) { return { ok: false, status: 0, reason: 'HRP API에 연결할 수 없습니다.' }; }
  const body = await response.json().catch(() => ({}));
  if (response.ok) return { ok: true, body };
  const reason = response.status === 401 ? '로그인이 필요합니다.' : response.status === 403 ? '이 기능을 사용할 HRP 권한이 없습니다.' : (body.detail || `오류 ${response.status}`);
  return { ok: false, status: response.status, reason, body };
}
