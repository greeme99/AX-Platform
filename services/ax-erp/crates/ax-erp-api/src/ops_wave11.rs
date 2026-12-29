// Ops Wave 11: Outbox DLQ Summary by Type & Ops Status (Latest Daily Report)

use axum::{extract::State, routing::get, Json, Router};
use chrono::Utc;
use erp_core::AppError;
use serde_json::{json, Value};

use crate::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/system/outbox-dlq/summary", get(get_dlq_summary))
        .route("/system/ops-status", get(get_ops_status))
}

async fn get_dlq_summary(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let rows: Vec<(String, i64)> = sqlx::query_as(
        r#"
        SELECT type, COUNT(*)
        FROM erp.outbox
        WHERE archived_at IS NOT NULL
        GROUP BY type
        ORDER BY COUNT(*) DESC, type ASC
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let total: i64 = rows.iter().map(|r| r.1).sum();
    let by_type: Vec<Value> = rows
        .into_iter()
        .map(|r| json!({ "type": r.0, "count": r.1 }))
        .collect();

    Ok(Json(json!({
        "totalCount": total,
        "byType": by_type,
    })))
}

async fn get_ops_status(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let (erp_tables,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'erp'",
    )
    .fetch_one(&state.pool)
    .await?;

    let latest_report: Option<Value> = (|| {
        let dir = std::fs::read_dir("logs").ok()?;
        let mut files: Vec<_> = dir
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|s| s.starts_with("ops_daily_") && s.ends_with(".json"))
                    .unwrap_or(false)
            })
            .collect();
        files.sort();
        let latest = files.pop()?;
        let content = std::fs::read_to_string(latest).ok()?;
        serde_json::from_str::<Value>(&content).ok()
    })();

    Ok(Json(json!({
        "erpTableCount": erp_tables,
        "latestDailyReport": latest_report,
        "checkedAt": Utc::now(),
    })))
}
