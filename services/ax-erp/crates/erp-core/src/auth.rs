// Keycloak OIDC / JWKS Bearer JWT verification (aligned with AX-CRM auth.rs convention).
use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use jsonwebtoken::{decode, decode_header, jwk::JwkSet, Algorithm, DecodingKey, Validation};
use serde::Deserialize;
use tokio::sync::RwLock;

use crate::AppError;

const JWKS_REFETCH_INTERVAL: Duration = Duration::from_secs(30);

#[derive(Clone, Debug)]
pub struct AuthConfig {
    pub issuer: String,
    pub jwks_url: String,
    pub audience: Option<String>,
}

impl AuthConfig {
    pub fn from_issuer(
        issuer: String,
        jwks_url_override: Option<String>,
        audience: Option<String>,
    ) -> Self {
        let trimmed = issuer.trim_end_matches('/').to_string();
        let jwks_url = jwks_url_override
            .filter(|u| !u.trim().is_empty())
            .unwrap_or_else(|| format!("{trimmed}/protocol/openid-connect/certs"));
        Self {
            issuer: trimmed,
            jwks_url,
            audience,
        }
    }
}

#[derive(Clone, Default)]
pub struct JwksCache {
    set: Arc<RwLock<Option<JwkSet>>>,
    last_fetch: Arc<RwLock<Option<Instant>>>,
}

impl JwksCache {
    pub fn new() -> Self {
        Self::default()
    }

    async fn fetch(&self, client: &reqwest::Client, jwks_url: &str) -> Result<JwkSet, AppError> {
        {
            let mut last = self.last_fetch.write().await;
            if last.is_some_and(|t| t.elapsed() < JWKS_REFETCH_INTERVAL)
                && self.set.read().await.is_some()
            {
                return Err(AppError::unauthorized("JWKS 재조회 대기 중입니다"));
            }
            *last = Some(Instant::now());
        }

        let set = client
            .get(jwks_url)
            .send()
            .await
            .map_err(|err| {
                tracing::warn!(error = %err, jwks_url, "JWKS request failed");
                AppError::unauthorized("인증 서버 JWKS 조회에 실패했습니다")
            })?
            .error_for_status()
            .map_err(|err| {
                tracing::warn!(error = %err, jwks_url, "JWKS HTTP error");
                AppError::unauthorized("인증 서버 JWKS 응답이 올바르지 않습니다")
            })?
            .json::<JwkSet>()
            .await
            .map_err(|_| AppError::unauthorized("유효하지 않은 JWKS 형식입니다"))?;

        *self.set.write().await = Some(set.clone());
        Ok(set)
    }

    async fn key_for(
        &self,
        client: &reqwest::Client,
        jwks_url: &str,
        kid: &str,
    ) -> Result<DecodingKey, AppError> {
        let cached = self.set.read().await.clone();
        let set = match cached {
            Some(set) if set.find(kid).is_some() => set,
            _ => self.fetch(client, jwks_url).await?,
        };
        let jwk = set
            .find(kid)
            .ok_or_else(|| AppError::unauthorized("알 수 없는 토큰 서명 키(kid)입니다"))?;
        DecodingKey::from_jwk(jwk)
            .map_err(|_| AppError::unauthorized("서명 키(JWK) 변환에 실패했습니다"))
    }
}

#[derive(Debug, Deserialize)]
struct RealmAccess {
    #[serde(default)]
    roles: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct Claims {
    #[serde(default)]
    sub: Option<String>,
    #[serde(default)]
    company_code: Option<String>,
    #[serde(default)]
    roles: Vec<String>,
    #[serde(default)]
    realm_access: Option<RealmAccess>,
    #[serde(default)]
    preferred_username: Option<String>,
}

/// Verified caller identity attached to Axum request extensions.
#[derive(Clone, Debug)]
pub struct Actor {
    pub actor_id: String,
    pub username: Option<String>,
    pub company_code: Option<String>,
    pub roles: Vec<String>,
}

impl Actor {
    pub fn has_role(&self, role: &str) -> bool {
        self.roles
            .iter()
            .any(|r| r == role || r == "platform:admin" || r == "erp:admin")
    }

    pub fn require_any_role(&self, allowed: &[&str]) -> Result<(), AppError> {
        if allowed.iter().any(|r| self.has_role(r)) {
            Ok(())
        } else {
            Err(AppError {
                status: axum::http::StatusCode::FORBIDDEN,
                title: "Forbidden".to_string(),
                detail: format!("필요한 역할 권한이 없습니다 (허용: {})", allowed.join(", ")),
            })
        }
    }
}

#[derive(Clone)]
pub struct JwksVerifier {
    config: AuthConfig,
    cache: JwksCache,
    http: reqwest::Client,
}

impl JwksVerifier {
    pub fn new(config: AuthConfig) -> Self {
        Self {
            config,
            cache: JwksCache::new(),
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(5))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new()),
        }
    }

    pub async fn verify_bearer(&self, auth_header: Option<&str>) -> Result<Actor, AppError> {
        let token = extract_bearer_token(auth_header)?;
        let header = decode_header(token)
            .map_err(|_| AppError::unauthorized("유효하지 않은 JWT 헤더입니다"))?;
        if header.alg != Algorithm::RS256 {
            return Err(AppError::unauthorized("지원하지 않는 JWT 서명 알고리즘입니다"));
        }
        let kid = header
            .kid
            .as_deref()
            .ok_or_else(|| AppError::unauthorized("JWT 헤더에 kid가 없습니다"))?;

        let key = self.cache.key_for(&self.http, &self.config.jwks_url, kid).await?;
        verify_with_key(token, &key, &self.config.issuer, self.config.audience.as_deref())
    }
}

pub fn extract_bearer_token(auth_header: Option<&str>) -> Result<&str, AppError> {
    let raw = auth_header
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::unauthorized("Authorization Bearer 토큰이 필요합니다"))?;
    let (scheme, token) = raw
        .split_once(' ')
        .ok_or_else(|| AppError::unauthorized("유효하지 않은 Authorization 헤더 형식입니다"))?;
    if !scheme.eq_ignore_ascii_case("bearer") || token.trim().is_empty() {
        return Err(AppError::unauthorized("Bearer 토큰 형식이 올바르지 않습니다"));
    }
    Ok(token.trim())
}

pub fn verify_with_key(
    token: &str,
    key: &DecodingKey,
    issuer: &str,
    audience: Option<&str>,
) -> Result<Actor, AppError> {
    let mut validation = Validation::new(Algorithm::RS256);
    validation.set_issuer(&[issuer]);
    match audience {
        Some(aud) if !aud.trim().is_empty() => {
            validation.set_audience(&[aud]);
        }
        _ => {
            validation.validate_aud = false;
        }
    }

    let data = decode::<Claims>(token, key, &validation).map_err(|err| {
        tracing::warn!(error = %err, issuer, audience = ?audience, "JWT validation failed");
        AppError::unauthorized("토큰 검증에 실패했습니다")
    })?;
    let claims = data.claims;

    let actor_id = claims
        .sub
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            claims
                .preferred_username
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .map(ToOwned::to_owned)
        .ok_or_else(|| {
            AppError::unauthorized("토큰에 사용자 식별자(sub/preferred_username)가 없습니다")
        })?;

    let mut roles = claims.roles;
    if let Some(realm) = claims.realm_access {
        for r in realm.roles {
            if !roles.contains(&r) {
                roles.push(r);
            }
        }
    }

    Ok(Actor {
        actor_id,
        username: claims.preferred_username,
        company_code: claims.company_code,
        roles,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use jsonwebtoken::{encode, EncodingKey, Header};
    use serde::Serialize;

    #[derive(Serialize)]
    struct TestClaims<'a> {
        sub: &'a str,
        iss: &'a str,
        aud: &'a str,
        exp: usize,
        company_code: &'a str,
        roles: Vec<&'a str>,
    }

    #[test]
    fn extracts_bearer_token_case_insensitively() {
        assert_eq!(extract_bearer_token(Some("Bearer abc.def.ghi")).unwrap(), "abc.def.ghi");
        assert_eq!(extract_bearer_token(Some("bearer xyz")).unwrap(), "xyz");
        assert!(extract_bearer_token(None).is_err());
        assert!(extract_bearer_token(Some("Basic dXNlcjpwYXNz")).is_err());
        assert!(extract_bearer_token(Some("Bearer   ")).is_err());
    }

    #[test]
    fn verifies_hs256_rejected_for_rs256_endpoint() {
        let mut header = Header::new(Algorithm::HS256);
        header.kid = Some("k1".to_string());
        let claims = TestClaims {
            sub: "u-1",
            iss: "http://keycloak.local/realms/ax-enterprise",
            aud: "ax-erp-api",
            exp: 4_102_444_800,
            company_code: "COMP1",
            roles: vec!["erp:operator"],
        };
        let token = encode(&header, &claims, &EncodingKey::from_secret(b"secret")).unwrap();
        let res = verify_with_key(
            &token,
            &DecodingKey::from_secret(b"secret"),
            "http://keycloak.local/realms/ax-enterprise",
            Some("ax-erp-api"),
        );
        assert!(res.is_err());
    }

    #[test]
    fn actor_role_check_grants_platform_and_erp_admin() {
        let op = Actor {
            actor_id: "u1".into(),
            username: None,
            company_code: Some("C1".into()),
            roles: vec!["erp:operator".into()],
        };
        assert!(op.has_role("erp:operator"));
        assert!(!op.has_role("erp:supervisor"));

        let admin = Actor {
            actor_id: "u2".into(),
            username: None,
            company_code: None,
            roles: vec!["platform:admin".into()],
        };
        assert!(admin.has_role("erp:supervisor"));
    }
}
