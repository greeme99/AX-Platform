// HRP 사원·부서 기준정보를 행 단위 CloudEvent로 발행한다 (MASTER_DATA_STANDARD 2단계, ADR-025).
// 대상은 HRP_RELAY_MAP(JSON: {"<eventType>":[{"target":"amp","url":"..."}]})이고 Event Archive에도 독립 적재한다.
// version = updated_at(ms) — 소비자의 단조 가드 기준. 소비자는 eventId 멱등.
use crate::{fail, App};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::Response,
    Json,
};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;
use std::collections::HashMap;
use uuid::Uuid;

pub const EMPLOYEE_SYNCED: &str = "com.ax.hrp.employee.synced.v1";
pub const DEPARTMENT_SYNCED: &str = "com.ax.hrp.department.synced.v1";

#[derive(Deserialize, Clone, Debug, PartialEq)]
pub struct Target {
    pub target: String,
    pub url: String,
}

/// HRP_RELAY_MAP 파싱. 잘못된 값은 빈 맵(발행 대상 없음)으로 처리한다.
pub fn parse_relay_map(raw: Option<&str>) -> HashMap<String, Vec<Target>> {
    raw.and_then(|s| serde_json::from_str::<HashMap<String, Vec<Target>>>(s).ok())
        .unwrap_or_default()
}

pub fn envelope(event_type: &str, data: Value) -> Value {
    json!({
        "specversion": "1.0",
        "id": Uuid::new_v4().to_string(),
        "source": "/domains/hrp",
        "type": event_type,
        "time": Utc::now(),
        "datacontenttype": "application/json",
        "data": data,
    })
}

#[derive(Deserialize)]
pub struct DeptUpsert {
    #[serde(rename = "deptName")]
    name: String,
    #[serde(rename = "parentDeptCode")]
    parent: Option<String>,
    #[serde(rename = "deptLevel")]
    level: Option<i32>,
    #[serde(rename = "isActive")]
    active: Option<bool>,
}

/// PUT /api/v1/hrp/departments/{deptCode} — 부서 멱등 Upsert (HRP가 부서 SSOT).
pub async fn department_upsert(
    State(a): State<App>,
    Path(code): Path<String>,
    Json(v): Json<DeptUpsert>,
) -> Result<Json<Value>, Response> {
    if code.is_empty() || code.len() > 32 || !code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(fail(StatusCode::BAD_REQUEST, "Invalid request", "deptCode format"));
    }
    sqlx::query(
        "insert into hrp.departments(dept_code,dept_name,parent_dept_code,dept_level,is_active,updated_at) values($1,$2,$3,$4,$5,now())
         on conflict (dept_code) do update set dept_name=excluded.dept_name,parent_dept_code=excluded.parent_dept_code,
         dept_level=excluded.dept_level,is_active=excluded.is_active,updated_at=now()",
    )
    .bind(&code)
    .bind(&v.name)
    .bind(&v.parent)
    .bind(v.level.unwrap_or(1))
    .bind(v.active.unwrap_or(true))
    .execute(&a.pool)
    .await
    .map_err(|_| fail(StatusCode::SERVICE_UNAVAILABLE, "Database unavailable", "department upsert failed"))?;
    Ok(Json(json!({"success": true, "data": {"deptCode": code}})))
}

/// POST /api/v1/hrp/events/publish-sync — 전 사원·부서를 행 단위 이벤트로 Fan-Out 발행한다.
pub async fn publish(State(a): State<App>) -> Result<Json<Value>, Response> {
    let db = |_| fail(StatusCode::SERVICE_UNAVAILABLE, "Database unavailable", "sync query failed");
    let depts = sqlx::query(
        "select company_code,dept_code,dept_name,parent_dept_code,dept_level,is_active,
                (extract(epoch from updated_at)*1000)::bigint as version from hrp.departments order by dept_level,dept_code",
    )
    .fetch_all(&a.pool)
    .await
    .map_err(db)?;
    let emps = sqlx::query(
        "select company_code,emp_no,name,dept_code,position_title,email,status,keycloak_user_id,
                (extract(epoch from updated_at)*1000)::bigint as version from hrp.employees order by emp_no",
    )
    .fetch_all(&a.pool)
    .await
    .map_err(db)?;

    let now = Utc::now().to_rfc3339();
    let mut events = Vec::with_capacity(depts.len() + emps.len());
    for r in &depts {
        events.push(envelope(DEPARTMENT_SYNCED, json!({
            "companyCode": r.get::<String,_>("company_code"),
            "deptCode": r.get::<String,_>("dept_code"),
            "deptName": r.get::<String,_>("dept_name"),
            "parentDeptCode": r.get::<Option<String>,_>("parent_dept_code"),
            "deptLevel": r.get::<i32,_>("dept_level"),
            "isActive": r.get::<bool,_>("is_active"),
            "version": r.get::<i64,_>("version"),
            "syncedAt": now,
        })));
    }
    for r in &emps {
        events.push(envelope(EMPLOYEE_SYNCED, json!({
            "companyCode": r.get::<String,_>("company_code"),
            "empNo": r.get::<String,_>("emp_no"),
            "name": r.get::<String,_>("name"),
            "deptCode": r.get::<String,_>("dept_code"),
            "positionTitle": r.get::<String,_>("position_title"),
            "email": r.get::<String,_>("email"),
            "status": r.get::<String,_>("status"),
            "keycloakUserId": r.get::<Option<String>,_>("keycloak_user_id"),
            "version": r.get::<i64,_>("version"),
            "syncedAt": now,
        })));
    }

    let map = parse_relay_map(std::env::var("HRP_RELAY_MAP").ok().as_deref());
    let secret = std::env::var("INTERNAL_EVENT_SECRET").unwrap_or_default();
    let mut delivered: HashMap<String, u32> = HashMap::new();
    let mut failed: HashMap<String, u32> = HashMap::new();
    for e in &events {
        let t = e["type"].as_str().unwrap_or_default();
        // Archive는 배달 성공과 무관하게 독립 적재(ADR-024).
        let _ = a.http.post(&a.cfg.archive).json(e).send().await;
        for tg in map.get(t).into_iter().flatten() {
            let ok = a.http.post(&tg.url).header("x-internal-event-secret", &secret).json(e).send().await
                .map(|r| r.status().is_success()).unwrap_or(false);
            *(if ok { &mut delivered } else { &mut failed }).entry(tg.target.clone()).or_default() += 1;
        }
    }
    Ok(Json(json!({
        "success": failed.is_empty(),
        "departments": depts.len(),
        "employees": emps.len(),
        "delivered": delivered,
        "failed": failed,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relay_map_parses_targets_and_ignores_garbage() {
        let m = parse_relay_map(Some(r#"{"com.ax.hrp.employee.synced.v1":[{"target":"amp","url":"http://x/a"}]}"#));
        assert_eq!(m[EMPLOYEE_SYNCED], vec![Target { target: "amp".into(), url: "http://x/a".into() }]);
        assert!(parse_relay_map(Some("not-json")).is_empty());
        assert!(parse_relay_map(None).is_empty());
    }

    #[test]
    fn envelope_carries_type_source_and_data() {
        let e = envelope(DEPARTMENT_SYNCED, json!({"deptCode":"PROD-01"}));
        assert_eq!(e["type"], DEPARTMENT_SYNCED);
        assert_eq!(e["source"], "/domains/hrp");
        assert_eq!(e["data"]["deptCode"], "PROD-01");
        assert!(e["id"].as_str().unwrap().len() >= 32);
    }
}
