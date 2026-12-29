use chrono::{DateTime, Utc};
use erp_core::{claim_inbox_event, AppError, DomainEventEnvelope};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

/// Determines whether an MDM partner event projects to `(customers, vendors)`.
pub fn partner_routes(partner_type: Option<&str>) -> (bool, bool) {
    match partner_type
        .map(|s| s.trim().to_ascii_uppercase())
        .as_deref()
    {
        Some("VENDOR") | Some("SUPPLIER") => (false, true),
        Some("BOTH") => (true, true),
        _ => (true, false),
    }
}

#[derive(Debug, Serialize)]
pub struct SyncResult {
    pub applied: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemPayload {
    pub id: Uuid,
    pub item_code: String,
    pub item_name: String,
    pub item_type: Option<String>,
    pub base_uom: Option<String>,
    pub revision: Option<String>,
    pub status: Option<String>,
    pub company_code: String,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemDeactivatedPayload {
    pub id: Uuid,
    pub item_code: Option<String>,
    pub status: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartnerPayload {
    pub id: Uuid,
    pub partner_code: String,
    pub partner_name: String,
    #[serde(default)]
    pub partner_type: Option<String>,
    pub country_code: Option<String>,
    pub currency: Option<String>,
    pub payment_term: Option<String>,
    pub status: Option<String>,
    pub company_code: String,
    #[serde(default)]
    pub version: Option<i32>,
    #[serde(default)]
    pub roles: Option<Vec<PartnerRolePayload>>,
}

#[derive(Debug, Deserialize)]
pub struct PartnerRolePayload {
    pub role: String,
    #[serde(rename = "isActive")]
    pub is_active: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BomComponentPayload {
    pub component_item_id: Uuid,
    pub qty_per: Decimal,
    pub uom: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BomReleasedPayload {
    pub parent_item_id: Uuid,
    pub components: Vec<BomComponentPayload>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WmsStockAdjustedPayload {
    pub warehouse_code: String,
    pub item_id: Uuid,
    pub company_code: String,
    pub qty_delta: Decimal,
    pub ref_type: Option<String>,
    pub ref_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WarehouseSyncedPayload {
    pub id: Uuid,
    pub company_code: String,
    pub warehouse_code: String,
    pub warehouse_name: String,
    pub status: Option<String>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErpHandoffRequestedPayload {
    pub correlation_id: Option<String>,
}

pub async fn handle_item_upserted(
    pool: &PgPool,
    envelope: DomainEventEnvelope<ItemPayload>,
) -> Result<SyncResult, AppError> {
    let mut tx = pool.begin().await?;
    if !claim_inbox_event(&mut tx, envelope.id, &envelope.event_type).await? {
        return Ok(SyncResult { applied: false });
    }
    let p = envelope.data;
    sqlx::query(
        r#"
        INSERT INTO erp.item_references
            (item_id, item_code, item_name, item_type, base_uom, revision, status, company_code, source_updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (item_id) DO UPDATE SET
            item_code = EXCLUDED.item_code,
            item_name = EXCLUDED.item_name,
            item_type = EXCLUDED.item_type,
            base_uom = EXCLUDED.base_uom,
            revision = EXCLUDED.revision,
            status = EXCLUDED.status,
            company_code = EXCLUDED.company_code,
            source_updated_at = EXCLUDED.source_updated_at
        "#,
    )
    .bind(p.id)
    .bind(p.item_code)
    .bind(p.item_name)
    .bind(p.item_type.unwrap_or_else(|| "PRODUCT".to_string()))
    .bind(p.base_uom.unwrap_or_else(|| "EA".to_string()))
    .bind(p.revision.unwrap_or_else(|| "A".to_string()))
    .bind(p.status.unwrap_or_else(|| "ACTIVE".to_string()))
    .bind(p.company_code)
    .bind(p.updated_at.unwrap_or_else(Utc::now))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(SyncResult { applied: true })
}

pub async fn handle_item_deactivated(
    pool: &PgPool,
    envelope: DomainEventEnvelope<ItemDeactivatedPayload>,
) -> Result<SyncResult, AppError> {
    let mut tx = pool.begin().await?;
    if !claim_inbox_event(&mut tx, envelope.id, &envelope.event_type).await? {
        return Ok(SyncResult { applied: false });
    }
    let status = envelope.data.status.unwrap_or_else(|| "INACTIVE".to_string());
    sqlx::query(
        r#"
        UPDATE erp.item_references
        SET status = $2, source_updated_at = NOW()
        WHERE item_id = $1
        "#,
    )
    .bind(envelope.data.id)
    .bind(status)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(SyncResult { applied: true })
}

pub async fn handle_partner_upserted(
    pool: &PgPool,
    envelope: DomainEventEnvelope<PartnerPayload>,
) -> Result<SyncResult, AppError> {
    let mut tx = pool.begin().await?;
    if !claim_inbox_event(&mut tx, envelope.id, &envelope.event_type).await? {
        return Ok(SyncResult { applied: false });
    }
    let p = envelope.data;
    let (to_customer, to_vendor) = partner_routes(p.partner_type.as_deref());
    let country = p.country_code.unwrap_or_else(|| "KR".to_string());
    let currency = p.currency.unwrap_or_else(|| "KRW".to_string());
    let status = p.status.unwrap_or_else(|| "ACTIVE".to_string());
    let version = p.version.unwrap_or(0);
    let customer_role_active = p.roles.as_ref().is_some_and(|roles| roles.iter().any(|r| r.role == "CUSTOMER" && r.is_active));
    let mut applied = false;

    if to_customer {
        let rows = sqlx::query(
            r#"
            INSERT INTO erp.customers
                (id, customer_code, customer_name, mdm_partner_id, country_code, currency, payment_term, status, company_code, mdm_version, customer_role_active)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            ON CONFLICT (customer_code) DO UPDATE SET
                customer_name = EXCLUDED.customer_name,
                mdm_partner_id = EXCLUDED.mdm_partner_id,
                country_code = EXCLUDED.country_code,
                currency = EXCLUDED.currency,
                payment_term = COALESCE(EXCLUDED.payment_term, erp.customers.payment_term),
                status = EXCLUDED.status,
                company_code = EXCLUDED.company_code,
                mdm_version = EXCLUDED.mdm_version,
                customer_role_active = EXCLUDED.customer_role_active,
                updated_at = NOW()
            WHERE erp.customers.mdm_version <= EXCLUDED.mdm_version
              AND (erp.customers.mdm_partner_id IS NULL OR erp.customers.mdm_partner_id = EXCLUDED.mdm_partner_id)
            "#,
        )
        .bind(Uuid::now_v7())
        .bind(&p.partner_code)
        .bind(&p.partner_name)
        .bind(p.id)
        .bind(&country)
        .bind(&currency)
        .bind(&p.payment_term)
        .bind(&status)
        .bind(&p.company_code)
        .bind(version)
        .bind(customer_role_active)
        .execute(&mut *tx)
        .await?;
        applied |= rows.rows_affected() > 0;
    }

    if to_vendor {
        let rows = sqlx::query(
            r#"
            INSERT INTO erp.vendors
                (id, vendor_code, vendor_name, mdm_partner_id, country_code, currency, payment_term, status, company_code)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            ON CONFLICT (vendor_code) DO UPDATE SET
                vendor_name = EXCLUDED.vendor_name,
                mdm_partner_id = EXCLUDED.mdm_partner_id,
                country_code = EXCLUDED.country_code,
                currency = EXCLUDED.currency,
                payment_term = COALESCE(EXCLUDED.payment_term, erp.vendors.payment_term),
                status = EXCLUDED.status,
                company_code = EXCLUDED.company_code,
                updated_at = NOW()
            "#,
        )
        .bind(Uuid::now_v7())
        .bind(&p.partner_code)
        .bind(&p.partner_name)
        .bind(p.id)
        .bind(&country)
        .bind(&currency)
        .bind(&p.payment_term)
        .bind(&status)
        .bind(&p.company_code)
        .execute(&mut *tx)
        .await?;
        applied |= rows.rows_affected() > 0;
    }

    tx.commit().await?;
    Ok(SyncResult { applied })
}

pub async fn handle_warehouse_synced(
    pool: &PgPool,
    envelope: DomainEventEnvelope<WarehouseSyncedPayload>,
) -> Result<SyncResult, AppError> {
    let mut tx = pool.begin().await?;
    if !claim_inbox_event(&mut tx, envelope.id, &envelope.event_type).await? {
        return Ok(SyncResult { applied: false });
    }
    let p = envelope.data;
    sqlx::query(
        r#"
        INSERT INTO erp.warehouse_references
            (warehouse_id, company_code, warehouse_code, warehouse_name, status, source_updated_at)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (warehouse_id) DO UPDATE SET
            company_code = EXCLUDED.company_code,
            warehouse_code = EXCLUDED.warehouse_code,
            warehouse_name = EXCLUDED.warehouse_name,
            status = EXCLUDED.status,
            source_updated_at = EXCLUDED.source_updated_at
        "#,
    )
    .bind(p.id)
    .bind(p.company_code)
    .bind(p.warehouse_code)
    .bind(p.warehouse_name)
    .bind(p.status.unwrap_or_else(|| "ACTIVE".to_string()))
    .bind(p.updated_at.unwrap_or_else(Utc::now))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(SyncResult { applied: true })
}

pub async fn handle_crm_handoff_requested(
    pool: &PgPool,
    envelope: DomainEventEnvelope<ErpHandoffRequestedPayload>,
) -> Result<SyncResult, AppError> {
    let mut tx = pool.begin().await?;
    if !claim_inbox_event(&mut tx, envelope.id, &envelope.event_type).await? {
        return Ok(SyncResult { applied: false });
    }
    tracing::info!(
        event_id = %envelope.id,
        correlation_id = ?envelope.data.correlation_id,
        "CRM handoff accepted into erp.inbox_events"
    );
    tx.commit().await?;
    Ok(SyncResult { applied: true })
}

pub async fn handle_bom_released(
    pool: &PgPool,
    envelope: DomainEventEnvelope<BomReleasedPayload>,
) -> Result<SyncResult, AppError> {
    let mut tx = pool.begin().await?;
    if !claim_inbox_event(&mut tx, envelope.id, &envelope.event_type).await? {
        return Ok(SyncResult { applied: false });
    }
    let p = envelope.data;
    for comp in p.components {
        if comp.qty_per <= Decimal::ZERO {
            continue;
        }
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
        .bind(p.parent_item_id)
        .bind(comp.component_item_id)
        .bind(comp.qty_per)
        .bind(comp.uom.unwrap_or_else(|| "EA".to_string()))
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(SyncResult { applied: true })
}

pub async fn handle_wms_stock_adjusted(
    pool: &PgPool,
    envelope: DomainEventEnvelope<WmsStockAdjustedPayload>,
) -> Result<SyncResult, AppError> {
    let mut tx = pool.begin().await?;
    if !claim_inbox_event(&mut tx, envelope.id, &envelope.event_type).await? {
        return Ok(SyncResult { applied: false });
    }
    let p = envelope.data;
    sqlx::query(
        r#"
        INSERT INTO erp.inventory (id, warehouse_code, item_id, company_code, qty_on_hand, updated_at)
        VALUES ($1, $2, $3, $4, $5, NOW())
        ON CONFLICT (warehouse_code, item_id) DO UPDATE SET
            qty_on_hand = erp.inventory.qty_on_hand + EXCLUDED.qty_on_hand,
            updated_at = NOW()
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(&p.warehouse_code)
    .bind(p.item_id)
    .bind(&p.company_code)
    .bind(p.qty_delta)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO erp.inventory_tx (id, warehouse_code, item_id, tx_type, qty_delta, ref_type, ref_id)
        VALUES ($1, $2, $3, 'ADJUST', $4, $5, $6)
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(&p.warehouse_code)
    .bind(p.item_id)
    .bind(p.qty_delta)
    .bind(p.ref_type.unwrap_or_else(|| "WMS_STOCK_ADJUST".to_string()))
    .bind(p.ref_id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(SyncResult { applied: true })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partner_routing_separates_customer_vendor_and_both() {
        assert_eq!(partner_routes(None), (true, false));
        assert_eq!(partner_routes(Some("CUSTOMER")), (true, false));
        assert_eq!(partner_routes(Some("vendor")), (false, true));
        assert_eq!(partner_routes(Some("SUPPLIER")), (false, true));
        assert_eq!(partner_routes(Some("BOTH")), (true, true));
    }
}
