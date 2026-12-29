use std::collections::{HashMap, HashSet};

use axum::{
    extract::{Extension, Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use erp_core::{auth::Actor, claim_inbox_event, next_code, AppError, DomainEventEnvelope};
use erp_domain::engineering_scm::{
    assert_eco_reviewable, compute_forecast_mape, compute_sop_gap, normalize_eco_change_type,
    BomTreeNode, CreateDemandForecastDto, CreateEcoRequestDto, DemandForecast, EcoRequest,
    ForecastAccuracySummary, ScmSopApprovedPayload, SopGapRow,
};
use rust_decimal::Decimal;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{verify_internal_secret, AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/engineering/bom-tree/:item_id", get(bom_tree))
        .route("/engineering/eco", get(list_eco).post(create_eco))
        .route("/engineering/eco/:id/approve", post(approve_eco))
        .route("/engineering/eco/:id/reject", post(reject_eco))
        .route(
            "/scm/demand-forecasts",
            get(list_demand_forecasts).post(create_demand_forecast),
        )
        .route("/scm/demand-forecasts/accuracy", get(forecast_accuracy))
        .route("/scm/sop", get(sop_view))
}

fn build_bom_tree(
    parent_id: Uuid,
    edges: &HashMap<Uuid, Vec<(Uuid, Decimal, String)>>,
    depth: usize,
    visited: &mut HashSet<Uuid>,
) -> Vec<BomTreeNode> {
    if depth > 10 {
        return Vec::new();
    }
    let Some(children_edges) = edges.get(&parent_id) else {
        return Vec::new();
    };
    let mut nodes = Vec::with_capacity(children_edges.len());
    for (comp_id, qty_per, uom) in children_edges {
        let sub_children = if visited.insert(*comp_id) {
            let sub = build_bom_tree(*comp_id, edges, depth + 1, visited);
            visited.remove(comp_id);
            sub
        } else {
            Vec::new()
        };
        nodes.push(BomTreeNode {
            parent_item_id: parent_id,
            component_item_id: *comp_id,
            qty_per: *qty_per,
            uom: uom.clone(),
            depth,
            children: sub_children,
        });
    }
    nodes
}

async fn bom_tree(
    State(state): State<AppState>,
    Path(item_id): Path<Uuid>,
) -> Result<Json<Vec<BomTreeNode>>, AppError> {
    let rows: Vec<(Uuid, Uuid, Decimal, String)> = sqlx::query_as(
        "SELECT parent_item_id, component_item_id, qty_per, uom FROM erp.bom_items ORDER BY parent_item_id, component_item_id",
    )
    .fetch_all(&state.pool)
    .await?;

    let mut edges: HashMap<Uuid, Vec<(Uuid, Decimal, String)>> = HashMap::new();
    for (p, c, q, u) in rows {
        edges.entry(p).or_default().push((c, q, u));
    }
    let mut visited = HashSet::new();
    visited.insert(item_id);
    Ok(Json(build_bom_tree(item_id, &edges, 1, &mut visited)))
}

async fn list_eco(State(state): State<AppState>) -> Result<Json<Vec<EcoRequest>>, AppError> {
    let items: Vec<EcoRequest> =
        sqlx::query_as("SELECT * FROM erp.eco_requests ORDER BY created_at DESC")
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(items))
}

async fn create_eco(
    State(state): State<AppState>,
    Json(dto): Json<CreateEcoRequestDto>,
) -> Result<(StatusCode, Json<EcoRequest>), AppError> {
    let change_type = normalize_eco_change_type(dto.change_type.as_deref())?;
    if matches!(change_type, "ADD" | "UPDATE")
        && dto.new_qty_per.map_or(true, |q| q <= Decimal::ZERO)
    {
        return Err(AppError::bad_request(
            "ADD/UPDATE 유형 ECO는 0보다 큰 newQtyPer 값이 필요합니다",
        ));
    }
    let eco_no = next_code(&state.pool, "ECO").await?;
    let eco: EcoRequest = sqlx::query_as(
        r#"
        INSERT INTO erp.eco_requests
            (id, eco_no, item_id, component_item_id, change_type, new_qty_per, uom, reason)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(eco_no)
    .bind(dto.item_id)
    .bind(dto.component_item_id)
    .bind(change_type)
    .bind(dto.new_qty_per)
    .bind(dto.uom.unwrap_or_else(|| "EA".to_string()))
    .bind(dto.reason)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(eco)))
}

async fn approve_eco(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(id): Path<Uuid>,
) -> Result<Json<EcoRequest>, AppError> {
    if let Some(Extension(a)) = actor {
        a.require_any_role(&["erp:supervisor", "erp:admin"])?;
    }
    let mut tx = state.pool.begin().await?;
    let existing: EcoRequest = sqlx::query_as("SELECT * FROM erp.eco_requests WHERE id = $1")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::not_found("ECO 요청을 찾을 수 없습니다"))?;
    assert_eco_reviewable(&existing.status)?;

    match existing.change_type.as_str() {
        "ADD" | "UPDATE" => {
            let qty = existing.new_qty_per.unwrap_or(Decimal::ONE);
            sqlx::query(
                r#"
                INSERT INTO erp.bom_items (id, parent_item_id, component_item_id, qty_per, uom)
                VALUES ($1, $2, $3, $4, $5)
                ON CONFLICT (parent_item_id, component_item_id) DO UPDATE SET
                    qty_per = EXCLUDED.qty_per,
                    uom = EXCLUDED.uom
                "#,
            )
            .bind(Uuid::now_v7())
            .bind(existing.item_id)
            .bind(existing.component_item_id)
            .bind(qty)
            .bind(&existing.uom)
            .execute(&mut *tx)
            .await?;
        }
        "REMOVE" => {
            sqlx::query(
                "DELETE FROM erp.bom_items WHERE parent_item_id = $1 AND component_item_id = $2",
            )
            .bind(existing.item_id)
            .bind(existing.component_item_id)
            .execute(&mut *tx)
            .await?;
        }
        _ => {}
    }

    let updated: EcoRequest = sqlx::query_as(
        r#"
        UPDATE erp.eco_requests
        SET status = 'APPROVED', approved_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND status = 'DRAFT'
        RETURNING *
        "#,
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(updated))
}

async fn reject_eco(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(id): Path<Uuid>,
) -> Result<Json<EcoRequest>, AppError> {
    if let Some(Extension(a)) = actor {
        a.require_any_role(&["erp:supervisor", "erp:admin"])?;
    }
    let updated: EcoRequest = sqlx::query_as(
        r#"
        UPDATE erp.eco_requests
        SET status = 'REJECTED', updated_at = NOW()
        WHERE id = $1 AND status = 'DRAFT'
        RETURNING *
        "#,
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| {
        AppError::conflict(
            "Invalid state transition",
            "DRAFT 상태의 ECO만 반려할 수 있습니다",
        )
    })?;

    Ok(Json(updated))
}

async fn list_demand_forecasts(
    State(state): State<AppState>,
) -> Result<Json<Vec<DemandForecast>>, AppError> {
    let items: Vec<DemandForecast> = sqlx::query_as(
        "SELECT * FROM erp.demand_forecasts ORDER BY period_key DESC, item_id ASC",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(items))
}

async fn create_demand_forecast(
    State(state): State<AppState>,
    Json(dto): Json<CreateDemandForecastDto>,
) -> Result<(StatusCode, Json<DemandForecast>), AppError> {
    if dto.forecast_qty < Decimal::ZERO {
        return Err(AppError::bad_request("수요예측 수량은 0 이상이어야 합니다"));
    }
    let forecast_no = next_code(&state.pool, "DEMAND_FORECAST").await?;
    let row: DemandForecast = sqlx::query_as(
        r#"
        INSERT INTO erp.demand_forecasts
            (id, forecast_no, item_id, company_code, period_key, forecast_qty, actual_qty)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(forecast_no)
    .bind(dto.item_id)
    .bind(dto.company_code)
    .bind(dto.period_key)
    .bind(dto.forecast_qty)
    .bind(dto.actual_qty)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(row)))
}

async fn forecast_accuracy(
    State(state): State<AppState>,
) -> Result<Json<ForecastAccuracySummary>, AppError> {
    let pairs: Vec<(Decimal, Decimal)> = sqlx::query_as(
        "SELECT forecast_qty, actual_qty FROM erp.demand_forecasts WHERE actual_qty IS NOT NULL AND actual_qty > 0",
    )
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(ForecastAccuracySummary {
        evaluated_count: pairs.len(),
        mape_pct: compute_forecast_mape(&pairs),
    }))
}

async fn sop_view(State(state): State<AppState>) -> Result<Json<Vec<SopGapRow>>, AppError> {
    let demand_rows: Vec<(Uuid, Decimal)> = sqlx::query_as(
        "SELECT item_id, COALESCE(SUM(forecast_qty), 0) FROM erp.demand_forecasts GROUP BY item_id ORDER BY item_id",
    )
    .fetch_all(&state.pool)
    .await?;

    let on_hand_rows: Vec<(Uuid, Decimal)> = sqlx::query_as(
        "SELECT item_id, COALESCE(SUM(qty_on_hand), 0) FROM erp.inventory GROUP BY item_id",
    )
    .fetch_all(&state.pool)
    .await?;
    let on_hand_map: HashMap<Uuid, Decimal> = on_hand_rows.into_iter().collect();

    let on_order_rows: Vec<(Uuid, Decimal)> = sqlx::query_as(
        r#"
        SELECT pol.item_id, COALESCE(SUM(GREATEST(pol.ordered_qty - pol.received_qty, 0)), 0)
        FROM erp.purchase_order_lines pol
        JOIN erp.purchase_orders po ON po.id = pol.purchase_order_id
        WHERE po.status IN ('DRAFT', 'APPROVED', 'PARTIALLY_RECEIVED')
        GROUP BY pol.item_id
        "#,
    )
    .fetch_all(&state.pool)
    .await?;
    let on_order_map: HashMap<Uuid, Decimal> = on_order_rows.into_iter().collect();

    let rows = demand_rows
        .into_iter()
        .map(|(item_id, forecast_qty)| {
            let on_hand_qty = on_hand_map.get(&item_id).copied().unwrap_or(Decimal::ZERO);
            let on_order_qty = on_order_map.get(&item_id).copied().unwrap_or(Decimal::ZERO);
            SopGapRow {
                item_id,
                forecast_qty,
                on_hand_qty,
                on_order_qty,
                gap_qty: compute_sop_gap(forecast_qty, on_hand_qty, on_order_qty),
            }
        })
        .collect();

    Ok(Json(rows))
}

/// Idempotent consumer for AX-SCM `com.ax.scm.sop.approved.v1` events.
pub async fn scm_sop_approved_event(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(event): Json<DomainEventEnvelope<ScmSopApprovedPayload>>,
) -> Result<Json<Value>, AppError> {
    verify_internal_secret(&state, &headers)?;

    let mut tx = state.pool.begin().await?;
    if !claim_inbox_event(&mut tx, event.id, &event.event_type).await? {
        tx.commit().await?;
        return Ok(Json(json!({ "applied": false, "eventId": event.id })));
    }

    let mut inserted = 0usize;
    for item in event.data.items {
        if item.forecast_qty < Decimal::ZERO {
            continue;
        }
        let forecast_no = next_code(&state.pool, "DEMAND_FORECAST").await?;
        sqlx::query(
            r#"
            INSERT INTO erp.demand_forecasts
                (id, forecast_no, item_id, company_code, period_key, forecast_qty)
            VALUES ($1, $2, $3, $4, $5, $6)
            "#,
        )
        .bind(Uuid::now_v7())
        .bind(forecast_no)
        .bind(item.item_id)
        .bind(&event.data.company_code)
        .bind(&item.period_key)
        .bind(item.forecast_qty)
        .execute(&mut *tx)
        .await?;
        inserted += 1;
    }

    tx.commit().await?;
    Ok(Json(json!({
        "applied": true,
        "eventId": event.id,
        "insertedCount": inserted,
    })))
}
