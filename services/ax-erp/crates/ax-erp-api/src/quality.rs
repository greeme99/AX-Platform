use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use erp_core::{
    claim_inbox_event, enqueue_outbox, event_types, next_code, AppError, DomainEventEnvelope,
};
use erp_domain::quality::{
    compute_cp_cpk, normalize_capa_status, normalize_inspection_type, normalize_inspection_verdict,
    CapaAction, CreateCapaActionDto, CreateInspectionStandardDto, CreateQualityInspectionDto,
    InspectionStandard, QmsInspectionCompletedPayload, QualityInspection, SpcSummary,
    UpdateCapaStatusDto,
};
use rust_decimal::prelude::ToPrimitive;
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{verify_internal_secret, AppState};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectionQuery {
    pub item_id: Option<Uuid>,
    pub inspection_type: Option<String>,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/quality/standards",
            get(list_standards).post(create_standard),
        )
        .route(
            "/quality/inspections",
            get(list_inspections).post(create_inspection),
        )
        .route("/quality/spc/:item_id", get(spc_summary))
        .route("/quality/capa", get(list_capa).post(create_capa))
        .route("/quality/capa/:id/status", post(update_capa_status))
}

async fn list_standards(
    State(state): State<AppState>,
) -> Result<Json<Vec<InspectionStandard>>, AppError> {
    let items: Vec<InspectionStandard> = sqlx::query_as(
        "SELECT * FROM erp.inspection_standards ORDER BY created_at DESC",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(items))
}

async fn create_standard(
    State(state): State<AppState>,
    Json(dto): Json<CreateInspectionStandardDto>,
) -> Result<(StatusCode, Json<InspectionStandard>), AppError> {
    let inspection_type = normalize_inspection_type(dto.inspection_type.as_deref())?;
    let std_row: InspectionStandard = sqlx::query_as(
        r#"
        INSERT INTO erp.inspection_standards
            (id, item_id, inspection_type, characteristic, lsl, usl, target_value, uom)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(dto.item_id)
    .bind(inspection_type)
    .bind(dto.characteristic)
    .bind(dto.lsl)
    .bind(dto.usl)
    .bind(dto.target_value)
    .bind(dto.uom.unwrap_or_else(|| "EA".to_string()))
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(std_row)))
}

async fn list_inspections(
    State(state): State<AppState>,
    Query(q): Query<InspectionQuery>,
) -> Result<Json<Vec<QualityInspection>>, AppError> {
    let items: Vec<QualityInspection> = match (q.item_id, q.inspection_type) {
        (Some(item), Some(itype)) => {
            sqlx::query_as(
                "SELECT * FROM erp.quality_inspections WHERE item_id = $1 AND inspection_type = $2 ORDER BY inspected_at DESC",
            )
            .bind(item)
            .bind(itype)
            .fetch_all(&state.pool)
            .await?
        }
        (Some(item), None) => {
            sqlx::query_as(
                "SELECT * FROM erp.quality_inspections WHERE item_id = $1 ORDER BY inspected_at DESC",
            )
            .bind(item)
            .fetch_all(&state.pool)
            .await?
        }
        (None, Some(itype)) => {
            sqlx::query_as(
                "SELECT * FROM erp.quality_inspections WHERE inspection_type = $1 ORDER BY inspected_at DESC",
            )
            .bind(itype)
            .fetch_all(&state.pool)
            .await?
        }
        (None, None) => {
            sqlx::query_as("SELECT * FROM erp.quality_inspections ORDER BY inspected_at DESC")
                .fetch_all(&state.pool)
                .await?
        }
    };
    Ok(Json(items))
}

async fn create_inspection(
    State(state): State<AppState>,
    Json(dto): Json<CreateQualityInspectionDto>,
) -> Result<(StatusCode, Json<QualityInspection>), AppError> {
    let inspection_type = normalize_inspection_type(dto.inspection_type.as_deref())?;
    let verdict = normalize_inspection_verdict(&dto.verdict)?;
    let inspection_no = next_code(&state.pool, "QUALITY_INSPECTION").await?;

    let row: QualityInspection = sqlx::query_as(
        r#"
        INSERT INTO erp.quality_inspections
            (id, inspection_no, item_id, inspection_type, ref_type, ref_id, lot_no, sample_qty, defect_qty, measured_value, verdict, source)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'ERP')
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(inspection_no)
    .bind(dto.item_id)
    .bind(inspection_type)
    .bind(dto.ref_type)
    .bind(dto.ref_id)
    .bind(dto.lot_no)
    .bind(dto.sample_qty.unwrap_or(Decimal::ONE))
    .bind(dto.defect_qty.unwrap_or(Decimal::ZERO))
    .bind(dto.measured_value)
    .bind(verdict)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(row)))
}

async fn spc_summary(
    State(state): State<AppState>,
    Path(item_id): Path<Uuid>,
) -> Result<Json<SpcSummary>, AppError> {
    let std_spec: Option<(Option<Decimal>, Option<Decimal>)> = sqlx::query_as(
        "SELECT lsl, usl FROM erp.inspection_standards WHERE item_id = $1 ORDER BY created_at DESC LIMIT 1",
    )
    .bind(item_id)
    .fetch_optional(&state.pool)
    .await?;
    let (lsl, usl) = std_spec.unwrap_or((None, None));

    let measured: Vec<(Decimal,)> = sqlx::query_as(
        "SELECT measured_value FROM erp.quality_inspections WHERE item_id = $1 AND measured_value IS NOT NULL ORDER BY inspected_at ASC",
    )
    .bind(item_id)
    .fetch_all(&state.pool)
    .await?;

    let vals: Vec<f64> = measured
        .into_iter()
        .filter_map(|(v,)| v.to_f64())
        .collect();
    let sample_count = vals.len();

    let (mean, std_dev, cp, cpk) = if sample_count >= 2 {
        let m = vals.iter().sum::<f64>() / sample_count as f64;
        let var = vals.iter().map(|x| (x - m).powi(2)).sum::<f64>() / (sample_count - 1) as f64;
        let sd = var.sqrt();
        let (cp, cpk) = match (usl.and_then(|v| v.to_f64()), lsl.and_then(|v| v.to_f64())) {
            (Some(u), Some(l)) => compute_cp_cpk(u, l, m, sd),
            _ => (None, None),
        };
        (Some(m), Some(sd), cp, cpk)
    } else if sample_count == 1 {
        (Some(vals[0]), None, None, None)
    } else {
        (None, None, None, None)
    };

    Ok(Json(SpcSummary {
        item_id,
        sample_count,
        lsl,
        usl,
        mean,
        std_dev,
        cp,
        cpk,
    }))
}

async fn list_capa(State(state): State<AppState>) -> Result<Json<Vec<CapaAction>>, AppError> {
    let items: Vec<CapaAction> =
        sqlx::query_as("SELECT * FROM erp.capa_actions ORDER BY created_at DESC")
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(items))
}

async fn create_capa(
    State(state): State<AppState>,
    Json(dto): Json<CreateCapaActionDto>,
) -> Result<(StatusCode, Json<CapaAction>), AppError> {
    let capa_no = next_code(&state.pool, "CAPA").await?;
    let row: CapaAction = sqlx::query_as(
        r#"
        INSERT INTO erp.capa_actions
            (id, capa_no, inspection_id, item_id, capa_type, title, root_cause, action_plan, due_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(capa_no)
    .bind(dto.inspection_id)
    .bind(dto.item_id)
    .bind(dto.capa_type.unwrap_or_else(|| "CORRECTIVE".to_string()))
    .bind(dto.title)
    .bind(dto.root_cause)
    .bind(dto.action_plan)
    .bind(dto.due_at)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(row)))
}

async fn update_capa_status(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(dto): Json<UpdateCapaStatusDto>,
) -> Result<Json<CapaAction>, AppError> {
    let next = normalize_capa_status(&dto.status)?;
    let row: CapaAction = sqlx::query_as(
        r#"
        UPDATE erp.capa_actions
        SET status = $2,
            closed_at = CASE WHEN $2 = 'CLOSED' THEN NOW() ELSE closed_at END,
            updated_at = NOW()
        WHERE id = $1
        RETURNING *
        "#,
    )
    .bind(id)
    .bind(next)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("CAPA 항목을 찾을 수 없습니다"))?;

    Ok(Json(row))
}

/// Idempotent consumer for AX-QMS inspection verdicts.
pub async fn qms_inspection_completed_event(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(event): Json<DomainEventEnvelope<QmsInspectionCompletedPayload>>,
) -> Result<Json<Value>, AppError> {
    verify_internal_secret(&state, &headers)?;
    let inspection_type = normalize_inspection_type(event.data.inspection_type.as_deref())?;
    let verdict = normalize_inspection_verdict(&event.data.verdict)?;

    let mut tx = state.pool.begin().await?;
    let claimed = claim_inbox_event(&mut tx, event.id, &event.event_type).await?;
    if !claimed {
        tx.commit().await?;
        return Ok(Json(json!({ "applied": false, "eventId": event.id })));
    }

    let inspection_no = next_code(&state.pool, "QUALITY_INSPECTION").await?;
    let id = Uuid::now_v7();
    sqlx::query(
        r#"
        INSERT INTO erp.quality_inspections
            (id, inspection_no, item_id, inspection_type, lot_no, sample_qty, defect_qty, measured_value, verdict, source, external_event_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'QMS', $10)
        "#,
    )
    .bind(id)
    .bind(&inspection_no)
    .bind(event.data.item_id)
    .bind(inspection_type)
    .bind(&event.data.lot_no)
    .bind(event.data.sample_qty.unwrap_or(Decimal::ONE))
    .bind(event.data.defect_qty.unwrap_or(Decimal::ZERO))
    .bind(event.data.measured_value)
    .bind(verdict)
    .bind(event.id)
    .execute(&mut *tx)
    .await?;

    enqueue_outbox(
        &mut tx,
        event_types::QUALITY_INSPECTION_RECORDED,
        &json!({
            "inspectionId": id,
            "inspectionNo": inspection_no,
            "itemId": event.data.item_id,
            "verdict": verdict,
            "source": "QMS",
        }),
    )
    .await?;

    tx.commit().await?;
    Ok(Json(json!({
        "applied": true,
        "eventId": event.id,
        "inspectionId": id,
        "inspectionNo": inspection_no,
    })))
}
