// 플레이북 따라 하기 진도를 로그인 계정에 저장한다. 바뀐 사례만 받는다.
use std::collections::HashMap;

use axum::{extract::State, http::StatusCode, routing::get, Extension, Json, Router};
use erp_core::auth::Actor;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::AppState;

#[derive(Deserialize)]
struct Patch {
    cases: HashMap<String, Vec<u8>>,
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/me/playbook-progress", get(load).patch(save))
}

type Reply = Result<Json<Value>, (StatusCode, &'static str)>;

fn db_error(e: sqlx::Error) -> (StatusCode, &'static str) {
    tracing::error!(error = %e, "playbook progress");
    (StatusCode::INTERNAL_SERVER_ERROR, "database error")
}

async fn load(State(state): State<AppState>, actor: Option<Extension<Actor>>) -> Reply {
    let Extension(actor) = actor.ok_or((StatusCode::UNAUTHORIZED, "sign in required"))?;
    let row: Option<Value> = sqlx::query_scalar("SELECT progress FROM erp.playbook_progress WHERE user_sub = $1")
        .bind(&actor.actor_id)
        .fetch_optional(&state.pool)
        .await
        .map_err(db_error)?;
    Ok(Json(json!({ "progress": row.unwrap_or_else(|| json!({})) })))
}

async fn save(State(state): State<AppState>, actor: Option<Extension<Actor>>, Json(req): Json<Patch>) -> Reply {
    let Extension(actor) = actor.ok_or((StatusCode::UNAUTHORIZED, "sign in required"))?;
    if !valid(&req.cases) {
        return Err((StatusCode::BAD_REQUEST, "invalid playbook progress"));
    }
    let row: Value = sqlx::query_scalar("INSERT INTO erp.playbook_progress AS t (user_sub, progress) VALUES ($1, (SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb) FROM jsonb_each($2::jsonb) WHERE value <> '[]'::jsonb)) ON CONFLICT (user_sub) DO UPDATE SET progress = (SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb) FROM jsonb_each(t.progress || $2::jsonb) WHERE value <> '[]'::jsonb), updated_at = now() RETURNING progress")
        .bind(&actor.actor_id)
        .bind(json!(req.cases))
        .fetch_one(&state.pool)
        .await
        .map_err(db_error)?;
    Ok(Json(json!({ "progress": row })))
}

/// 사례 ID와 항목 번호만 받는다.
fn valid(cases: &HashMap<String, Vec<u8>>) -> bool {
    cases.len() <= 500
        && cases.iter().all(|(id, items)| {
            (1..=20).contains(&id.len())
                && id.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'-')
                && items.len() <= 100
                && items.iter().all(|i| *i < 100)
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_bad_ids_and_items() {
        let one = |id: &str, item: u8| HashMap::from([(id.to_string(), vec![item])]);
        assert!(valid(&one("PB-01", 0)));
        assert!(!valid(&one("pb'; --", 0)));
        assert!(!valid(&one("PB-01", 100)));
    }
}
