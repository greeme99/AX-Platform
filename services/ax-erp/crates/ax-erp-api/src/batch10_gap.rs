// Batch 10 Gap Closure (VX01 Customs Landed Cost Summary, ME61 Vendor Grade Matrix, QM02 NCR Defect PPM Summary)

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
        .route("/procurement/customs-summary", get(get_customs_summary))
        .route("/procurement/vendor-eval-matrix", get(get_vendor_eval_matrix))
        .route("/quality/ncr-trend-summary", get(get_ncr_trend_summary))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

async fn get_customs_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let (decl_count, total_cif, total_duty, total_vat, total_landed): (i64, f64, f64, f64, f64) =
        sqlx::query_as(
            r#"
            SELECT COUNT(*),
                   COALESCE(SUM(cif_amount), 0)::float8,
                   COALESCE(SUM(duty_amount), 0)::float8,
                   COALESCE(SUM(vat_amount), 0)::float8,
                   COALESCE(SUM(landed_cost), 0)::float8
            FROM erp.customs_declarations
            WHERE company_code = $1
            "#,
        )
        .bind(&cc)
        .fetch_one(&state.pool)
        .await?;

    let by_status: Vec<(String, i64, f64)> = sqlx::query_as(
        r#"
        SELECT status, COUNT(*), COALESCE(SUM(landed_cost), 0)::float8
        FROM erp.customs_declarations
        WHERE company_code = $1
        GROUP BY status
        ORDER BY status ASC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let effective_duty_pct = if total_cif > 0.0 {
        round2((total_duty / total_cif) * 100.0)
    } else {
        0.0
    };

    Ok(Json(json!({
        "companyCode": cc,
        "declarationCount": decl_count,
        "totalCif": round2(total_cif),
        "totalDuty": round2(total_duty),
        "totalVat": round2(total_vat),
        "totalLandedCost": round2(total_landed),
        "effectiveDutyPct": effective_duty_pct,
        "byStatus": by_status.into_iter().map(|r| json!({
            "status": r.0, "count": r.1, "landedCost": round2(r.2)
        })).collect::<Vec<_>>(),
    })))
}

async fn get_vendor_eval_matrix(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let (eval_count, avg_q, avg_d, avg_p, avg_total): (i64, f64, f64, f64, f64) = sqlx::query_as(
        r#"
        SELECT COUNT(*),
               COALESCE(AVG(quality_score), 0)::float8,
               COALESCE(AVG(delivery_score), 0)::float8,
               COALESCE(AVG(price_score), 0)::float8,
               COALESCE(AVG(total_score), 0)::float8
        FROM erp.vendor_evaluations
        "#,
    )
    .fetch_one(&state.pool)
    .await?;

    let by_grade: Vec<(String, i64, f64)> = sqlx::query_as(
        r#"
        SELECT grade, COUNT(*), COALESCE(AVG(total_score), 0)::float8
        FROM erp.vendor_evaluations
        GROUP BY grade
        ORDER BY grade ASC
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!({
        "evalCount": eval_count,
        "avgQualityScore": round2(avg_q),
        "avgDeliveryScore": round2(avg_d),
        "avgPriceScore": round2(avg_p),
        "avgTotalScore": round2(avg_total),
        "byGrade": by_grade.into_iter().map(|r| json!({
            "grade": r.0, "count": r.1, "avgScore": round2(r.2)
        })).collect::<Vec<_>>(),
    })))
}

async fn get_ncr_trend_summary(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let (total_insp, ncr_count, total_sample, total_defect): (i64, i64, f64, f64) = sqlx::query_as(
        r#"
        SELECT COUNT(*),
               COUNT(*) FILTER (WHERE verdict IN ('FAIL', 'HOLD')),
               COALESCE(SUM(sample_qty), 0)::float8,
               COALESCE(SUM(defect_qty), 0)::float8
        FROM erp.quality_inspections
        "#,
    )
    .fetch_one(&state.pool)
    .await?;

    let by_type: Vec<(String, i64, f64)> = sqlx::query_as(
        r#"
        SELECT inspection_type,
               COUNT(*) FILTER (WHERE verdict IN ('FAIL', 'HOLD')) AS ncr_cnt,
               COALESCE(SUM(defect_qty), 0)::float8 AS defects
        FROM erp.quality_inspections
        GROUP BY inspection_type
        ORDER BY inspection_type ASC
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let defect_ppm = if total_sample > 0.0 {
        round2((total_defect / total_sample) * 1_000_000.0)
    } else {
        0.0
    };

    Ok(Json(json!({
        "totalInspections": total_insp,
        "ncrCount": ncr_count,
        "totalSampleQty": round2(total_sample),
        "totalDefectQty": round2(total_defect),
        "defectPpm": defect_ppm,
        "byType": by_type.into_iter().map(|r| json!({
            "inspectionType": r.0, "ncrCount": r.1, "defectQty": round2(r.2)
        })).collect::<Vec<_>>(),
    })))
}
