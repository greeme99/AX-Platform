use std::{collections::HashMap, fs, time::Duration};

use chrono::{DateTime, Utc};
use erp_core::{event_types, init_db_pool, AppConfig};
use serde_json::{json, Value};
use uuid::Uuid;

fn parse_event_relay_map() -> HashMap<String, Vec<String>> {
    let raw = match std::env::var("EVENT_RELAY_MAP") {
        Ok(v) if !v.trim().is_empty() => v,
        _ => return HashMap::new(),
    };
    let parsed: HashMap<String, serde_json::Value> = match serde_json::from_str(&raw) {
        Ok(m) => m,
        Err(e) => {
            tracing::warn!(error = %e, "EVENT_RELAY_MAP JSON parse failed; ignoring");
            return HashMap::new();
        }
    };
    parsed.into_iter().map(|(k, v)| {
        let urls = match v {
            Value::String(s) => vec![s],
            Value::Array(arr) => arr.into_iter().filter_map(|x| x.as_str().map(String::from)).collect(),
            _ => vec![],
        };
        (k, urls)
    }).collect()
}

struct MesShipmentRelay {
    url: String,
    client: reqwest::Client,
}

fn mes_shipment_relays_from_env() -> Result<(Option<MesShipmentRelay>, Option<MesShipmentRelay>), String> {
    let instruction_url = std::env::var("MES_SHIPMENT_INSTRUCTION_URL").ok().filter(|v| !v.trim().is_empty());
    let reservation_url = std::env::var("MES_SHIPMENT_RESERVATION_URL").ok().filter(|v| !v.trim().is_empty());
    let identity_path = std::env::var("MES_SHIPMENT_INSTRUCTION_MTLS_IDENTITY_FILE").ok().filter(|v| !v.trim().is_empty());
    let ca_path = std::env::var("MES_SHIPMENT_INSTRUCTION_MTLS_CA_FILE").ok().filter(|v| !v.trim().is_empty());
    if instruction_url.is_none() && reservation_url.is_none() && identity_path.is_none() && ca_path.is_none() {
        return Ok((None, None));
    }
    let (Some(identity_path), Some(ca_path)) = (identity_path, ca_path) else {
        return Err("MES shipment relays require client identity PEM and trusted CA PEM together".to_string());
    };
    if instruction_url.is_none() && reservation_url.is_none() {
        return Err("MES mTLS identity and CA require at least one configured relay URL".to_string());
    }
    let identity = reqwest::Identity::from_pem(&fs::read(identity_path).map_err(|e| format!("MES mTLS identity file unavailable: {e}"))?)
        .map_err(|e| format!("MES mTLS identity PEM is invalid: {e}"))?;
    let ca = reqwest::Certificate::from_pem(&fs::read(ca_path).map_err(|e| format!("MES mTLS CA file unavailable: {e}"))?)
        .map_err(|e| format!("MES mTLS CA PEM is invalid: {e}"))?;
    let client = reqwest::Client::builder().identity(identity).add_root_certificate(ca)
        .timeout(Duration::from_secs(10)).build()
        .map_err(|e| format!("MES mTLS HTTP client configuration failed: {e}"))?;
    Ok((
        instruction_url.map(|url| MesShipmentRelay { url, client: client.clone() }),
        reservation_url.map(|url| MesShipmentRelay { url, client }),
    ))
}

fn shipment_instruction_envelope(row: &OutboxRow) -> serde_json::Value {
    let event_type = if row.event_type == event_types::SHIPMENT_INSTRUCTION_ISSUED_LEGACY {
        event_types::SHIPMENT_INSTRUCTION_ISSUED
    } else {
        row.event_type.as_str()
    };
    let source = if event_type == event_types::SHIPMENT_INSTRUCTION_ISSUED {
        "/domains/erp"
    } else {
        row.source.as_str()
    };
    let data = row.payload.clone();
    json!({
        "specversion": "1.0",
        "id": row.id,
        "type": event_type,
        "source": source,
        "time": row.time,
        "datacontenttype": "application/json",
        "data": data,
    })
}

fn reservation_evidence_envelope(row: &OutboxRow) -> serde_json::Value {
    json!({
        "specversion": "1.0",
        "id": row.id,
        "type": row.event_type,
        "source": row.source,
        "time": row.time,
        "datacontenttype": "application/json",
        "data": row.payload,
    })
}

#[derive(sqlx::FromRow)]
struct OutboxRow {
    id: Uuid,
    #[sqlx(rename = "type")]
    event_type: String,
    source: String,
    time: DateTime<Utc>,
    payload: Value,
    attempts: i32,
}

fn resolve_targets_owned(cfg: &AppConfig, relay_map: &HashMap<String, Vec<String>>, event_type: &str) -> Vec<String> {
    let mut targets = Vec::new();

    // EVENT_RELAY_MAP takes precedence when set
    if let Some(urls) = relay_map.get(event_type) {
        targets.extend(urls.iter().cloned());
    } else {
        // Fallback: individual URL env vars (legacy config)
        match event_type {
            event_types::SHIPMENT_INSTRUCTION_ISSUED => {
                if let Some(url) = cfg.wms_goods_issue_relay_url.as_deref() {
                    targets.push(url.to_string());
                }
            }
            event_types::INVOICE_ISSUED => {
                if let Some(url) = cfg.eis_invoice_issued_url.as_deref() {
                    targets.push(url.to_string());
                }
            }
            event_types::CUSTOMER_UPDATED => {
                if let Some(url) = cfg.crm_customer_updated_url.as_deref() {
                    targets.push(url.to_string());
                }
            }
            _ => {}
        }
    }

    if let Some(archive_url) = cfg.event_archive_url.as_deref() {
        if !targets.iter().any(|u| u == archive_url) {
            targets.push(archive_url.to_string());
        }
    }
    targets
}

// The mTLS HTTP status proves durable receipt, not that MES created a Shipment.
// Persist the exact MES-owned links and the delivery marker in one ERP transaction.
async fn persist_mes_shipment_links(pool: &sqlx::PgPool, row: &OutboxRow, ack: Value) -> Result<(), String> {
    let payload = &row.payload;
    let customer = payload.get("customer").ok_or("customer evidence absent")?;
    let links = ack.get("shipmentLinks").and_then(Value::as_array).ok_or("MES links absent")?;
    if ack.get("linkStatus").and_then(Value::as_str) != Some("LINKED") { return Err("MES shipment links pending".into()); }
    let lines = payload.get("lines").and_then(Value::as_array).ok_or("ERP instruction lines absent")?;
    if links.len() != lines.len() { return Err("MES link count differs from ERP lines".into()); }
    let instruction_id = payload.get("shipmentInstructionId").and_then(Value::as_str).ok_or("instruction ID absent")?;
    let erp_customer_id = customer.get("erpCustomerId").and_then(Value::as_str).ok_or("customer ID absent")?;
    let mdm_partner_id = customer.get("mdmPartnerId").and_then(Value::as_str).ok_or("MDM partner ID absent")?;
    let company = payload.get("companyCode").and_then(Value::as_str).ok_or("company absent")?;
    let warehouse = payload.get("warehouseCode").and_then(Value::as_str).ok_or("warehouse absent")?;
    let instruction_uuid = Uuid::parse_str(instruction_id).map_err(|e| e.to_string())?;
    let customer_uuid = Uuid::parse_str(erp_customer_id).map_err(|e| e.to_string())?;
    let mdm_uuid = Uuid::parse_str(mdm_partner_id).map_err(|e| e.to_string())?;
    let mut by_line = HashMap::new();
    for link in links {
        let line_id = link.get("lineId").and_then(Value::as_str).ok_or("MES line ID absent")?;
        let shipment_id = link.get("shipmentId").and_then(Value::as_str).ok_or("MES Shipment ID absent")?;
        if shipment_id.trim().is_empty() || shipment_id.len() > 200 || by_line.insert(line_id, shipment_id).is_some() {
            return Err("MES duplicate/invalid Shipment link".into());
        }
    }
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    for line in lines {
        let line_id = line
            .get("lineId")
            .or_else(|| line.get("sourceLineId"))
            .and_then(Value::as_str)
            .ok_or("ERP line ID absent")?;
        let shipment_id = *by_line.get(line_id).ok_or("MES line link missing")?;
        let item_id = line.get("itemId").and_then(Value::as_str).ok_or("ERP item ID absent")?;
        let uom = line.get("uom").and_then(Value::as_str).ok_or("ERP UOM absent")?;
        let quantity = line
            .get("quantity")
            .or_else(|| line.get("instructedQty"))
            .and_then(Value::as_str)
            .ok_or("ERP quantity absent")?;
        let line_uuid = Uuid::parse_str(line_id).map_err(|e| e.to_string())?;
        let item_uuid = Uuid::parse_str(item_id).map_err(|e| e.to_string())?;
        #[allow(clippy::type_complexity)]
        let existing: Option<(String, Uuid, Uuid, Uuid, String, String, String, rust_decimal::Decimal)> = sqlx::query_as(
            "SELECT mes_shipment_id, shipment_instruction_id, erp_customer_id, item_id, company_code, warehouse_code, uom, instructed_qty FROM erp.mes_shipment_line_links WHERE shipment_instruction_line_id=$1 FOR UPDATE"
        ).bind(line_uuid).fetch_optional(&mut *tx).await.map_err(|e| e.to_string())?;
        let qty = quantity.parse::<rust_decimal::Decimal>().map_err(|e| e.to_string())?;
        if let Some(saved) = existing {
            if saved != (shipment_id.to_owned(), instruction_uuid, customer_uuid, item_uuid, company.to_owned(), warehouse.to_owned(), uom.to_owned(), qty) {
                return Err("MES Shipment link conflicts with persisted ERP link".into());
            }
        } else {
            let line_exists: Option<(Uuid, Uuid, Uuid, String, rust_decimal::Decimal, String, String)> = sqlx::query_as(
                "SELECT si.id, so.customer_id, sil.item_id, si.warehouse_code, sil.instructed_qty, sil.uom, so.company_code FROM erp.shipment_instruction_lines sil JOIN erp.shipment_instructions si ON si.id=sil.shipment_instruction_id JOIN erp.sales_orders so ON so.id=si.sales_order_id WHERE sil.id=$1"
            ).bind(line_uuid).fetch_optional(&mut *tx).await.map_err(|e| e.to_string())?;
            if line_exists != Some((instruction_uuid, customer_uuid, item_uuid, warehouse.to_owned(), qty, uom.to_owned(), company.to_owned())) {
                return Err("ERP line differs from MES Shipment ACK".into());
            }
            let customer_ok: Option<(Uuid,)> = sqlx::query_as(
                "SELECT id FROM erp.customers WHERE id=$1 AND mdm_partner_id=$2 AND mdm_version>0 AND customer_role_active=TRUE AND status='ACTIVE' AND company_code=$3"
            ).bind(customer_uuid).bind(mdm_uuid).bind(company).fetch_optional(&mut *tx).await.map_err(|e| e.to_string())?;
            if customer_ok.is_none() { return Err("ERP MDM customer evidence revoked".into()); }
            sqlx::query("INSERT INTO erp.mes_shipment_line_links (shipment_instruction_line_id,shipment_instruction_id,mes_shipment_id,erp_customer_id,mdm_partner_id,item_id,company_code,warehouse_code,uom,instructed_qty,event_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)")
                .bind(line_uuid).bind(instruction_uuid).bind(shipment_id).bind(customer_uuid).bind(mdm_uuid)
                .bind(item_uuid).bind(company).bind(warehouse).bind(uom).bind(qty).bind(row.id)
                .execute(&mut *tx).await.map_err(|e| e.to_string())?;
        }
    }
    sqlx::query("UPDATE erp.outbox SET mes_published_at=NOW(),mes_attempts=mes_attempts+1 WHERE id=$1")
        .bind(row.id).execute(&mut *tx).await.map_err(|e| e.to_string())?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}

fn compute_backoff_ms(attempts: i32, base_ms: u64, cap_ms: u64) -> u64 {
    let exp = (attempts - 1).max(0).min(20) as u32;
    let backoff = base_ms.saturating_mul(2u64.saturating_pow(exp));
    backoff.min(cap_ms)
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "ax_erp_worker=info".into()),
        )
        .init();

    let cfg = AppConfig::from_env().expect("invalid configuration");
    let pool = init_db_pool(&cfg.database_url)
        .await
        .expect("failed to connect to PostgreSQL");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .expect("failed to build HTTP client");
    let (mes_instruction_relay, mes_reservation_relay) =
        mes_shipment_relays_from_env().expect("invalid MES mTLS relay configuration");
    let interval = Duration::from_millis(cfg.outbox_poll_ms);

    let relay_map = parse_event_relay_map();
    let relay_map_active = !relay_map.is_empty();

    tracing::info!(
        poll_ms = cfg.outbox_poll_ms,
        max_attempts = cfg.outbox_max_attempts,
        backoff_base_ms = cfg.outbox_backoff_base_ms,
        backoff_cap_ms = cfg.outbox_backoff_cap_ms,
        wms_relay = ?cfg.wms_goods_issue_relay_url,
        event_archive = ?cfg.event_archive_url,
        eis_relay = ?cfg.eis_invoice_issued_url,
        crm_relay = ?cfg.crm_customer_updated_url,
        relay_map_active,
        relay_map_routes = relay_map.len(),
        mes_shipment_instruction_mtls_enabled = mes_instruction_relay.is_some(),
        mes_shipment_reservation_mtls_enabled = mes_reservation_relay.is_some(),
        "ax-erp-worker started"
    );

    loop {
        let rows: Vec<OutboxRow> = match sqlx::query_as(
            r#"
            SELECT id, type, source, time::timestamptz AS time, payload, attempts
            FROM erp.outbox
            WHERE published_at IS NULL AND archived_at IS NULL
              AND type <> $1
              AND (next_retry_at IS NULL OR next_retry_at <= NOW())
            ORDER BY created_at ASC
            LIMIT 50
            "#,
        )
        .bind(event_types::SHIPMENT_LOT_RESERVATION_CREATED)
        .fetch_all(&pool)
        .await
        {
            Ok(r) => r,
            Err(err) => {
                tracing::error!(error = %err, "failed to poll erp.outbox");
                Vec::new()
            }
        };

        // Reservation evidence is independently acknowledged only after the MES
        // durable inbox confirms receipt. It is never marked by the legacy WMS relay.
        if let Some(mes) = &mes_reservation_relay {
            let rows: Vec<OutboxRow> = match sqlx::query_as(
                r#"SELECT id, type, source, time::timestamptz AS time, payload, attempts
                   FROM erp.outbox
                   WHERE type = $1 AND mes_published_at IS NULL AND archived_at IS NULL
                   ORDER BY created_at ASC
                   LIMIT 50"#,
            )
            .bind(event_types::SHIPMENT_LOT_RESERVATION_CREATED)
            .fetch_all(&pool)
            .await
            {
                Ok(rows) => rows,
                Err(err) => {
                    tracing::error!(error = %err, "failed to poll MES shipment LOT reservation evidence outbox");
                    Vec::new()
                }
            };
            for row in rows {
                let envelope = reservation_evidence_envelope(&row);
                match mes.client.post(&mes.url).json(&envelope).send().await {
                    Ok(resp) if resp.status().is_success() => {
                        let _ = sqlx::query(
                            "UPDATE erp.outbox SET mes_published_at = NOW(), mes_attempts = mes_attempts + 1 WHERE id = $1",
                        ).bind(row.id).execute(&pool).await;
                        tracing::info!(event_id = %row.id, "ERP reservation evidence durably acknowledged by MES mTLS inbox");
                    }
                    Ok(resp) => {
                        tracing::warn!(event_id = %row.id, status = %resp.status(), "MES reservation evidence relay returned non-2xx");
                        let _ = sqlx::query("UPDATE erp.outbox SET mes_attempts = mes_attempts + 1 WHERE id = $1")
                            .bind(row.id).execute(&pool).await;
                    }
                    Err(err) => {
                        tracing::warn!(event_id = %row.id, error = %err, "MES reservation evidence mTLS relay failed");
                        let _ = sqlx::query("UPDATE erp.outbox SET mes_attempts = mes_attempts + 1 WHERE id = $1")
                            .bind(row.id).execute(&pool).await;
                    }
                }
            }
        }

        for row in rows {
            let targets = resolve_targets_owned(&cfg, &relay_map, &row.event_type);

            if targets.is_empty() {
                let _ = sqlx::query(
                    "UPDATE erp.outbox SET published_at = NOW() WHERE id = $1",
                )
                .bind(row.id)
                .execute(&pool)
                .await;
                continue;
            }

            let envelope = json!({
                "specversion": "1.0",
                "id": row.id,
                "type": row.event_type,
                "source": row.source,
                "time": row.time,
                "datacontenttype": "application/json",
                "data": row.payload,
            });

            let mut all_ok = true;
            for url in &targets {
                let mut req = client.post(url.as_str()).json(&envelope);
                if let Some(secret) = &cfg.internal_event_secret {
                    req = req.header("x-internal-event-secret", secret);
                }
                match req.send().await {
                    Ok(resp) if resp.status().is_success() => {
                        tracing::info!(
                            event_id = %row.id,
                            event_type = %row.event_type,
                            target = url,
                            "outbox event relayed"
                        );
                    }
                    Ok(resp) => {
                        all_ok = false;
                        tracing::warn!(
                            event_id = %row.id,
                            event_type = %row.event_type,
                            target = url,
                            status = %resp.status(),
                            "relay returned non-2xx"
                        );
                    }
                    Err(err) => {
                        all_ok = false;
                        tracing::warn!(
                            event_id = %row.id,
                            event_type = %row.event_type,
                            target = url,
                            error = %err,
                            "relay request failed"
                        );
                    }
                }
            }

            if all_ok {
                let _ = sqlx::query(
                    "UPDATE erp.outbox SET published_at = NOW(), attempts = attempts + 1 WHERE id = $1",
                )
                .bind(row.id)
                .execute(&pool)
                .await;
            } else {
                let next_attempts = row.attempts + 1;
                if cfg.outbox_max_attempts > 0 && next_attempts >= cfg.outbox_max_attempts {
                    let _ = sqlx::query(
                        "UPDATE erp.outbox SET attempts = $2, archived_at = NOW() WHERE id = $1",
                    )
                    .bind(row.id)
                    .bind(next_attempts)
                    .execute(&pool)
                    .await;
                    tracing::error!(
                        event_id = %row.id,
                        event_type = %row.event_type,
                        attempts = next_attempts,
                        "outbox event moved to DLQ (archived_at set)"
                    );
                } else {
                    let backoff_ms = compute_backoff_ms(
                        next_attempts,
                        cfg.outbox_backoff_base_ms,
                        cfg.outbox_backoff_cap_ms,
                    );
                    let _ = sqlx::query(
                        "UPDATE erp.outbox SET attempts = $2, next_retry_at = NOW() + ($3 || ' milliseconds')::interval WHERE id = $1",
                    )
                    .bind(row.id)
                    .bind(next_attempts)
                    .bind(backoff_ms.to_string())
                    .execute(&pool)
                    .await;
                    tracing::warn!(
                        event_id = %row.id,
                        event_type = %row.event_type,
                        attempts = next_attempts,
                        backoff_ms,
                        "outbox event scheduled for retry"
                    );
                }
            }
        }

        // MES has an independent delivery marker. A successful WMS relay cannot acknowledge
        // the event for MES; retries keep the same outbox row UUID and canonical envelope.
        if let Some(mes) = &mes_instruction_relay {
            let rows: Vec<OutboxRow> = match sqlx::query_as(
                r#"SELECT id, type, source, time::timestamptz AS time, payload, attempts
                   FROM erp.outbox
                   WHERE (type = $1 OR type = $2) AND mes_published_at IS NULL AND archived_at IS NULL
                     AND payload ? 'customer'
                   ORDER BY created_at ASC
                   LIMIT 50"#,
            )
            .bind(event_types::SHIPMENT_INSTRUCTION_ISSUED)
            .bind(event_types::SHIPMENT_INSTRUCTION_ISSUED_LEGACY)
            .fetch_all(&pool)
            .await
            {
                Ok(rows) => rows,
                Err(err) => {
                    tracing::error!(error = %err, "failed to poll MES shipment-instruction outbox");
                    Vec::new()
                }
            };
            for row in rows {
                let envelope = shipment_instruction_envelope(&row);
                match mes.client.post(&mes.url).json(&envelope).send().await {
                    Ok(resp) if resp.status().is_success() => {
                        let result = match resp.json::<Value>().await {
                            Ok(ack) => persist_mes_shipment_links(&pool, &row, ack).await,
                            Err(err) => Err(err.to_string()),
                        };
                        match result {
                            Ok(()) => tracing::info!(event_id = %row.id, "MES Shipment IDs persisted before ERP LOT reservation"),
                            Err(err) => tracing::warn!(event_id = %row.id, error = %err, "MES Shipment link was not verified; retrying same event"),
                        }
                    }
                    Ok(resp) => {
                        tracing::warn!(event_id = %row.id, status = %resp.status(), "MES shipment-instruction relay returned non-2xx");
                        let _ = sqlx::query("UPDATE erp.outbox SET mes_attempts = mes_attempts + 1 WHERE id = $1")
                            .bind(row.id).execute(&pool).await;
                    }
                    Err(err) => {
                        tracing::warn!(event_id = %row.id, error = %err, "MES shipment-instruction mTLS relay failed");
                        let _ = sqlx::query("UPDATE erp.outbox SET mes_attempts = mes_attempts + 1 WHERE id = $1")
                            .bind(row.id).execute(&pool).await;
                    }
                }
            }
        }

        tokio::time::sleep(interval).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_cfg() -> AppConfig {
        AppConfig {
            database_url: String::new(),
            port: 4020,
            internal_event_secret: None,
            wms_goods_issue_relay_url: Some("http://wms/si".into()),
            event_archive_url: Some("http://archive/events".into()),
            eis_invoice_issued_url: Some("http://eis/invoice".into()),
            crm_customer_updated_url: Some("http://crm/customer".into()),
            outbox_poll_ms: 2000,
            outbox_max_attempts: 0,
            outbox_backoff_base_ms: 1000,
            outbox_backoff_cap_ms: 60_000,
            auth_required: true,
            keycloak_issuer: String::new(),
            keycloak_jwks_url: None,
            keycloak_audience: None,
            copilot_mode: "rule-based-v1".to_string(),
            gemini_api_key: None,
            gemini_model: "gemini-2.5-flash".to_string(),
        }
    }

    #[test]
    fn resolves_domain_and_archive_targets_legacy() {
        let cfg = test_cfg();
        let empty_map = HashMap::new();

        assert_eq!(
            resolve_targets_owned(&cfg, &empty_map, event_types::SHIPMENT_INSTRUCTION_ISSUED),
            vec!["http://wms/si", "http://archive/events"]
        );
        assert_eq!(
            resolve_targets_owned(&cfg, &empty_map, event_types::INVOICE_ISSUED),
            vec!["http://eis/invoice", "http://archive/events"]
        );
        assert_eq!(
            resolve_targets_owned(&cfg, &empty_map, event_types::CUSTOMER_UPDATED),
            vec!["http://crm/customer", "http://archive/events"]
        );
        assert_eq!(
            resolve_targets_owned(&cfg, &empty_map, event_types::PRODUCTION_ORDER_COMPLETED),
            vec!["http://archive/events"]
        );
    }

    #[test]
    fn relay_map_overrides_individual_urls() {
        let cfg = test_cfg();
        let mut relay_map = HashMap::new();
        relay_map.insert(
            event_types::SHIPMENT_INSTRUCTION_ISSUED.to_string(),
            vec!["http://wms/custom".to_string(), "http://crm/events".to_string()],
        );

        assert_eq!(
            resolve_targets_owned(&cfg, &relay_map, event_types::SHIPMENT_INSTRUCTION_ISSUED),
            vec!["http://wms/custom", "http://crm/events", "http://archive/events"]
        );
        // Non-mapped events still use individual URLs
        assert_eq!(
            resolve_targets_owned(&cfg, &relay_map, event_types::INVOICE_ISSUED),
            vec!["http://eis/invoice", "http://archive/events"]
        );
    }

    #[test]
    fn backoff_exponential_with_cap() {
        assert_eq!(compute_backoff_ms(1, 1000, 60_000), 1000);
        assert_eq!(compute_backoff_ms(2, 1000, 60_000), 2000);
        assert_eq!(compute_backoff_ms(3, 1000, 60_000), 4000);
        assert_eq!(compute_backoff_ms(4, 1000, 60_000), 8000);
        assert_eq!(compute_backoff_ms(7, 1000, 60_000), 60_000);
        assert_eq!(compute_backoff_ms(100, 1000, 60_000), 60_000);
        assert_eq!(compute_backoff_ms(0, 1000, 60_000), 1000);
    }
}
