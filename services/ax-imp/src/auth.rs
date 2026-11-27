// Keycloak JWKS로 AX-IMP Bearer JWT를 검증한다.
use jsonwebtoken::{decode, decode_header, jwk::JwkSet, Algorithm, DecodingKey, Validation};
use serde::Deserialize;
use std::sync::Arc;
use tokio::sync::RwLock;

#[derive(Clone)]
pub struct JwksCache(pub Arc<RwLock<Option<JwkSet>>>);

impl JwksCache {
    pub fn new() -> Self { Self(Arc::new(RwLock::new(None))) }

    pub async fn load(&self, client: &reqwest::Client, issuer: &str) -> Result<JwkSet, String> {
        if let Some(jwks) = self.0.read().await.clone() { return Ok(jwks); }
        let jwks = client
            .get(format!("{issuer}/protocol/openid-connect/certs"))
            .send().await.map_err(|_| "JWKS request failed".to_owned())?
            .error_for_status().map_err(|_| "JWKS response failed".to_owned())?
            .json::<JwkSet>().await.map_err(|_| "invalid JWKS response".to_owned())?;
        *self.0.write().await = Some(jwks.clone());
        Ok(jwks)
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct Claims {
    pub sub: String,
    pub company_code: String,
    #[serde(default)]
    pub roles: Vec<String>,
    #[serde(default)]
    pub sensitivity_clearance: u8,
    pub exp: usize,
    pub iss: String,
}

pub fn verify(token: &str, issuer: &str, jwks: &JwkSet) -> Result<Claims, String> {
    let header = decode_header(token).map_err(|_| "invalid JWT header".to_owned())?;
    let kid = header.kid.ok_or_else(|| "missing JWT key id".to_owned())?;
    let jwk = jwks.find(&kid).ok_or_else(|| "unknown JWT key id".to_owned())?;
    let key = DecodingKey::from_jwk(jwk).map_err(|_| "invalid JWT key".to_owned())?;
    let mut validation = Validation::new(Algorithm::RS256);
    validation.set_issuer(&[issuer]);
    validation.validate_aud = false;
    validation.set_required_spec_claims(&["exp", "iss", "sub"]);
    let claims = decode::<Claims>(token, &key, &validation)
        .map_err(|_| "JWT verification failed".to_owned())?
        .claims;
    if claims.company_code.is_empty() {
        return Err("missing company_code claim".to_owned());
    }
    Ok(claims)
}

pub fn can_manage_standards(claims: &Claims) -> bool {
    claims.roles.iter().any(|role| role == "platform:admin" || role == "portal-admin")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_standard_management_roles() {
        let claims = Claims { sub: "user".into(), company_code: "AX".into(), roles: vec!["portal-admin".into()], sensitivity_clearance: 0, exp: 0, iss: "issuer".into() };
        assert!(can_manage_standards(&claims));
    }
}
