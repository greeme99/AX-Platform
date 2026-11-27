// Keycloak JWKS로 AX-FPnMRP Bearer JWT를 캐시 검증한다.
use jsonwebtoken::{decode, decode_header, jwk::JwkSet, Algorithm, DecodingKey, Validation};
use serde::Deserialize;
use std::sync::Arc;
use tokio::sync::RwLock;

#[derive(Clone)]
pub struct JwksCache(pub Arc<RwLock<Option<JwkSet>>>);

impl JwksCache {
    pub fn new() -> Self {
        Self(Arc::new(RwLock::new(None)))
    }

    pub async fn load(&self, client: &reqwest::Client, issuer: &str) -> Result<JwkSet, String> {
        if let Some(k) = self.0.read().await.clone() {
            return Ok(k);
        }
        let jwks = client
            .get(format!("{issuer}/protocol/openid-connect/certs"))
            .send()
            .await
            .map_err(|_| "JWKS request failed".to_string())?
            .error_for_status()
            .map_err(|_| "JWKS response failed".to_string())?
            .json::<JwkSet>()
            .await
            .map_err(|_| "invalid JWKS".to_string())?;
        *self.0.write().await = Some(jwks.clone());
        Ok(jwks)
    }
}

#[allow(dead_code)]
#[derive(Clone, Deserialize)]
pub struct Claims {
    pub sub: String,
    pub company_code: String,
    #[serde(default)]
    pub roles: Vec<String>,
    pub exp: usize,
    pub iss: String,
}

pub fn verify(token: &str, issuer: &str, jwks: &JwkSet) -> Result<Claims, String> {
    let kid = decode_header(token)
        .map_err(|_| "invalid header".to_string())?
        .kid
        .ok_or("missing kid")?;
    let key = DecodingKey::from_jwk(jwks.find(&kid).ok_or("unknown kid")?)
        .map_err(|_| "invalid key".to_string())?;
    let mut validation = Validation::new(Algorithm::RS256);
    validation.set_issuer(&[issuer]);
    validation.validate_aud = false;
    validation.set_required_spec_claims(&["exp", "iss", "sub"]);
    let claims = decode::<Claims>(token, &key, &validation)
        .map_err(|_| "verification failed".to_string())?
        .claims;
    if claims.company_code.is_empty() {
        return Err("missing company_code".into());
    }
    Ok(claims)
}
