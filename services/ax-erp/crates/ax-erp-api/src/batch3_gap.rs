// Batch 3 Gap Closure:
// - ME61 Vendor Evaluation Summary (weighted score avg, grade distribution, top/bottom)
// - QM02 NCR Summary (FAIL/HOLD counts, IQC/IPQC/OQC breakdown, defect rate %)
// - VL10B Transfer Summary (PLANNED/IN_TRANSIT/RECEIVED counts, total qty, IC pair count)

use axum::{
    extract::{Query, State},
    routing::get,
    Json, Router,
};
use erp_core::AppError;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/procurement/vendor-eval-summary", get(get_vendor_eval_summary))
        .route("/quality/ncr-summary", get(get_ncr_summary))
        .route("/logistics/transfer-summary", get(get_transfer_summary))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

async fn get_vendor_eval_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let (cnt, avg_q, avg_d, avg_p, avg_total): (i64, Option<f64>, Option<f64>, Option<f64>, Option<f64>) =
        sqlx::query_as(
            r#"
            SELECT COUNT(*),
                   AVG(ve.quality_score)::float8,
                   AVG(ve.delivery_score)::float8,
                   AVG(ve.price_score)::float8,
                   AVG(ve.total_score)::float8
            FROM erp.vendor_evaluations ve
            JOIN erp.vendors v ON v.id = ve.vendor_id
            WHERE v.company_code = $1
            "#,
        )
        .bind(&cc)
        .fetch_one(&state.pool)
        .await?;

    let grades: Vec<(String, i64)> = sqlx::query_as(
        r#"
        SELECT ve.grade, COUNT(*)
        FROM erp.vendor_evaluations ve
        JOIN erp.vendors v ON v.id = ve.vendor_id
        WHERE v.company_code = $1
        GROUP BY ve.grade
        ORDER BY ve.grade ASC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let ranking: Vec<(String, String, String, f64, String)> = sqlx::query_as(
        r#"
        SELECT v.vendor_code, v.vendor_name, ve.eval_period, ve.total_score::float8, ve.grade
        FROM erp.vendor_evaluations ve
        JOIN erp.vendors v ON v.id = ve.vendor_id
        WHERE v.company_code = $1
        ORDER BY ve.total_score DESC
        LIMIT 20
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!({
        "companyCode": cc,
        "count": cnt,
        "avgQuality": round2(avg_q.unwrap_or(0.0)),
        "avgDelivery": round2(avg_d.unwrap_or(0.0)),
        "avgPrice": round2(avg_p.unwrap_or(0.0)),
        "avgTotal": round2(avg_total.unwrap_or(0.0)),
        "byGrade": grades.into_iter().map(|g| json!({ "grade": g.0, "count": g.1 })).collect::<Vec<_>>(),
        "ranking": ranking.into_iter().map(|r| json!({
            "vendorCode": r.0, "vendorName": r.1, "evalPeriod": r.2, "totalScore": r.3, "grade": r.4
        })).collect::<Vec<_>>(),
    })))
}

async fn get_ncr_summary(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let (total_insp, ncr_count, total_sample, total_defect): (i64, i64, Option<f64>, Option<f64>) =
        sqlx::query_as(
            r#"
            SELECT COUNT(*),
                   COUNT(*) FILTER (WHERE verdict IN ('FAIL', 'HOLD')),
                   SUM(sample_qty)::float8,
                   SUM(defect_qty)::float8
            FROM erp.quality_inspections
            "#,
        )
        .fetch_one(&state.pool)
        .await?;

    let by_type: Vec<(String, i64, i64)> = sqlx::query_as(
        r#"
        SELECT inspection_type,
               COUNT(*) AS total_cnt,
               COUNT(*) FILTER (WHERE verdict IN ('FAIL', 'HOLD')) AS ncr_cnt
        FROM erp.quality_inspections
        GROUP BY inspection_type
        ORDER BY inspection_type ASC
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let (capa_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.capa_actions")
        .fetch_one(&state.pool)
        .await?;

    let sample = total_sample.unwrap_or(0.0);
    let defect = total_defect.unwrap_or(0.0);
    let defect_rate = if sample > 0.0 {
        round2((defect / sample) * 100.0)
    } else {
        0.0
    };

    Ok(Json(json!({
        "totalInspections": total_insp,
        "ncrCount": ncr_count,
        "defectRatePct": defect_rate,
        "capaCount": capa_count,
        "byType": by_type.into_iter().map(|r| json!({
            "inspectionType": r.0, "totalCount": r.1, "ncrCount": r.2
        })).collect::<Vec<_>>(),
    })))
}

async fn get_transfer_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let rows: Vec<(String, i64, f64)> = sqlx::query_as(
        r#"
        SELECT status, COUNT(*), COALESCE(SUM(qty), 0)::float8
        FROM erp.transfer_orders
        WHERE company_code = $1
        GROUP BY status
        ORDER BY status ASC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let (ic_count, ic_amount): (i64, Option<f64>) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(qty * unit_price), 0)::float8 FROM erp.intercompany_pairs WHERE seller_company_code = $1 OR buyer_company_code = $1",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(json!({
        "companyCode": cc,
        "byStatus": rows.into_iter().map(|r| json!({
            "status": r.0, "count": r.1, "totalQty": round2(r.2)
        })).collect::<Vec<_>>(),
        "intercompanyCount": ic_count,
        "intercompanyAmount": round2(ic_amount.unwrap_or(0.0)),
    })))
}
