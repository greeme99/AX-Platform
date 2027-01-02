#![allow(unused_crate_dependencies)]
// AX-FPnMRP (Asprova APS+SCP 벤치마크 기반) 3-Tier 계획·스케줄링 Rust REST API 서버를 제공한다.
mod auth;
mod engine;

use axum::{
    extract::{Request, State},
    http::StatusCode,
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use engine::{build_benchmark_suite, BenchmarkSuite, PlanStatus, SimulateInput};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{postgres::PgPoolOptions, PgPool};
use std::{env, sync::Arc};
use tokio::sync::RwLock;
use tower_http::{cors::CorsLayer, trace::TraceLayer};
use uuid::Uuid;

const PORT: u16 = 4140;

#[derive(Clone)]
struct Cfg {
    port: u16,
    issuer: String,
    archive: String,
    require_auth: bool,
}

#[derive(Clone)]
struct AppState {
    cfg: Cfg,
    _pool: Option<PgPool>,
    http: reqwest::Client,
    jwks: auth::JwksCache,
    active_suite: Arc<RwLock<BenchmarkSuite>>,
}

#[derive(Serialize)]
struct Ready {
    success: bool,
    service: &'static str,
    port: u16,
    status: &'static str,
}

#[derive(Serialize)]
struct Problem {
    r#type: &'static str,
    title: &'static str,
    status: u16,
    detail: &'static str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TransitionReq {
    target_status: PlanStatus,
    approved_by: Option<String>,
}

fn cfg() -> Cfg {
    Cfg {
        port: env::var("PORT").ok().and_then(|v| v.parse().ok()).unwrap_or(PORT),
        issuer: env::var("KEYCLOAK_ISSUER")
            .unwrap_or_else(|_| "http://localhost:8081/realms/ax-enterprise".into()),
        archive: env::var("ARCHIVE_URL")
            .unwrap_or_else(|_| "http://127.0.0.1:4050/api/v1/internal/events/archive".into()),
        require_auth: env::var("REQUIRE_AUTH").map(|v| v == "true").unwrap_or(false),
    }
}

fn fail(status: StatusCode, title: &'static str, detail: &'static str) -> Response {
    (
        status,
        Json(Problem {
            r#type: "about:blank",
            title,
            status: status.as_u16(),
            detail,
        }),
    )
        .into_response()
}

async fn ready() -> Json<Ready> {
    Json(Ready {
        success: true,
        service: "ax-fpnmrp",
        port: PORT,
        status: "ready",
    })
}

async fn optional_guard(State(state): State<AppState>, mut req: Request, next: Next) -> Response {
    let token = req
        .headers()
        .get("authorization")
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.strip_prefix("Bearer "));
    match token {
        Some(t) => {
            let res = async {
                let jwks = state.jwks.load(&state.http, &state.cfg.issuer).await?;
                auth::verify(t, &state.cfg.issuer, &jwks)
            }
            .await;
            match res {
                Ok(claims) => {
                    req.extensions_mut().insert(claims);
                    next.run(req).await
                }
                Err(_) if state.cfg.require_auth => {
                    fail(StatusCode::UNAUTHORIZED, "Unauthorized", "valid Bearer JWT required")
                }
                Err(_) => next.run(req).await,
            }
        }
        None if state.cfg.require_auth => {
            fail(StatusCode::UNAUTHORIZED, "Unauthorized", "missing Bearer JWT")
        }
        None => next.run(req).await,
    }
}

async fn get_benchmark_suite(State(state): State<AppState>) -> Json<Value> {
    let suite = state.active_suite.read().await.clone();
    Json(json!({ "success": true, "data": suite }))
}

async fn post_simulate(
    State(state): State<AppState>,
    Json(req): Json<SimulateInput>,
) -> Json<Value> {
    let next = build_benchmark_suite(req, PlanStatus::Simulation);
    *state.active_suite.write().await = next.clone();
    Json(json!({ "success": true, "data": next }))
}

async fn post_transition(
    State(state): State<AppState>,
    Json(req): Json<TransitionReq>,
) -> Json<Value> {
    let mut suite = state.active_suite.write().await;
    suite.status = req.target_status.clone();
    let mut archive_published = false;

    if req.target_status == PlanStatus::Released {
        let event = json!({
            "specversion": "1.0",
            "id": Uuid::new_v4().to_string(),
            "source": "/domains/fpnmrp",
            "type": "com.ax.fpnmrp.plan.released.v1",
            "time": Utc::now(),
            "datacontenttype": "application/json",
            "data": {
                "versionCode": suite.version_code,
                "approvedBy": req.approved_by.unwrap_or_else(|| "PLAN_ADMIN".into()),
                "workOrderCount": suite.work_orders.len(),
                "mrpProposalCount": suite.mrp_rows.iter().filter(|r| r.proposal_qty > 0).count()
            }
        });
        if let Ok(resp) = state.http.post(&state.cfg.archive).json(&event).send().await {
            archive_published = resp.status().is_success();
        }
    }

    Json(json!({
        "success": true,
        "status": suite.status,
        "versionCode": suite.version_code,
        "archivePublished": archive_published,
        "data": suite.clone()
    }))
}

#[derive(Deserialize)]
struct PlaybookProgressReq {
    cases: Option<serde_json::Value>,
}

async fn get_playbook_progress(State(state): State<AppState>) -> Json<Value> {
    let Some(pool) = &state._pool else {
        return Json(json!({ "progress": {} }));
    };
    let _ = sqlx::query(
        "CREATE TABLE IF NOT EXISTS ppmrp.playbook_progress (actor_key TEXT PRIMARY KEY, cases_json JSONB NOT NULL DEFAULT '{}'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())",
    )
    .execute(pool)
    .await;
    let row: Option<Value> = sqlx::query_scalar("SELECT cases_json FROM ppmrp.playbook_progress WHERE actor_key = 'default'")
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    Json(json!({ "progress": row.unwrap_or_else(|| json!({})) }))
}

async fn save_playbook_progress(
    State(state): State<AppState>,
    Json(req): Json<PlaybookProgressReq>,
) -> Json<Value> {
    let incoming = req.cases.unwrap_or_else(|| json!({}));
    let Some(pool) = &state._pool else {
        return Json(json!({ "progress": incoming }));
    };
    let _ = sqlx::query(
        "CREATE TABLE IF NOT EXISTS ppmrp.playbook_progress (actor_key TEXT PRIMARY KEY, cases_json JSONB NOT NULL DEFAULT '{}'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())",
    )
    .execute(pool)
    .await;
    let current: Value = sqlx::query_scalar::<_, Value>("SELECT cases_json FROM ppmrp.playbook_progress WHERE actor_key = 'default'")
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .unwrap_or_else(|| json!({}));
    let mut merged = current.as_object().cloned().unwrap_or_default();
    if let Some(obj) = incoming.as_object() {
        for (k, v) in obj {
            merged.insert(k.clone(), v.clone());
        }
    }
    let merged_val = Value::Object(merged);
    let _ = sqlx::query(
        "INSERT INTO ppmrp.playbook_progress (actor_key, cases_json, updated_at) VALUES ('default', $1, NOW())
         ON CONFLICT (actor_key) DO UPDATE SET cases_json = EXCLUDED.cases_json, updated_at = NOW()",
    )
    .bind(&merged_val)
    .execute(pool)
    .await;
    Json(json!({ "progress": merged_val }))
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt::init();
    let cfg = cfg();
    let pool = match env::var("DATABASE_URL") {
        Ok(url) if !url.is_empty() => PgPoolOptions::new().max_connections(8).connect(&url).await.ok(),
        _ => None,
    };
    let initial = build_benchmark_suite(
        SimulateInput {
            version_code: Some("PLAN-2026-W48-V1".into()),
            horizon_weeks: Some(12),
            weights: None,
            feedback: None,
        },
        PlanStatus::Draft,
    );
    let port = cfg.port;
    let state = AppState {
        cfg,
        _pool: pool,
        http: reqwest::Client::new(),
        jwks: auth::JwksCache::new(),
        active_suite: Arc::new(RwLock::new(initial)),
    };

    let api = Router::new()
        .route("/api/v1/fpnmrp/benchmark-suite", get(get_benchmark_suite))
        .route("/api/v1/fpnmrp/simulate", post(post_simulate))
        .route("/api/v1/fpnmrp/versions/transition", post(post_transition))
        .route_layer(middleware::from_fn_with_state(state.clone(), optional_guard));

    let app = Router::new()
        .route("/api/v1/health/ready", get(ready))
        .route("/api/v1/fpnmrp/playbook-progress", get(get_playbook_progress).put(save_playbook_progress).patch(save_playbook_progress))
        .merge(api)
        .layer(CorsLayer::permissive())
        .layer(TraceLayer::new_for_http())
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .expect("AX-FPnMRP port bind failed");
    axum::serve(listener, app)
        .await
        .expect("AX-FPnMRP server failed");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn approved_port() {
        assert_eq!(PORT, 4140);
    }
}
