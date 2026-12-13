// HRP 사원·부서 이벤트 수신 Inbox (MASTER_DATA_STANDARD 2단계). HRP가 SSOT, AMP는 읽기 Projection.
// 불변식: eventId 멱등(amp.processed_events) · version 단조 가드 · X-Internal-Event-Secret 내부 인증.
use crate::{fail, App};
use axum::{extract::State, http::{HeaderMap, StatusCode}, response::Response, Json};
use serde_json::{json, Value};

fn check_secret(h: &HeaderMap) -> Result<(), Response> {
    let expected = std::env::var("INTERNAL_EVENT_SECRET").unwrap_or_default();
    if expected.is_empty() || h.get("x-internal-event-secret").and_then(|v| v.to_str().ok()) == Some(expected.as_str()) {
        Ok(())
    } else {
        Err(fail(StatusCode::UNAUTHORIZED, "Unauthorized", "invalid X-Internal-Event-Secret"))
    }
}

/// 공통 봉투 검증. (eventId, eventType, data, version)
pub fn parse(e: &Value, expected_type: &str) -> Result<(String, Value, i64), &'static str> {
    let id = e.get("id").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 64).ok_or("id required")?;
    if e.get("type").and_then(Value::as_str) != Some(expected_type) {
        return Err("unexpected event type");
    }
    let data = e.get("data").cloned().filter(Value::is_object).ok_or("data required")?;
    let version = data.get("version").and_then(Value::as_i64).unwrap_or(0);
    Ok((id.to_owned(), data, version))
}

fn s<'a>(d: &'a Value, k: &str) -> Option<&'a str> {
    d.get(k).and_then(Value::as_str)
}

async fn apply(a: &App, h: &HeaderMap, e: &Value, ty: &'static str) -> Result<Json<Value>, Response> {
    check_secret(h)?;
    let (id, d, version) = parse(e, ty).map_err(|m| fail(StatusCode::BAD_REQUEST, "Invalid CloudEvent", m))?;
    let db = |_| fail(StatusCode::SERVICE_UNAVAILABLE, "Database unavailable", "inbox write failed");
    let mut tx = a.pool.begin().await.map_err(db)?;
    let fresh = sqlx::query("insert into amp.processed_events(event_id,event_type) values($1,$2) on conflict do nothing")
        .bind(&id).bind(ty).execute(&mut *tx).await.map_err(db)?.rows_affected() == 1;
    if !fresh {
        return Ok(Json(json!({"status": "DUPLICATE", "eventId": id})));
    }
    let company = s(&d, "companyCode").unwrap_or("AX");
    let applied = if ty == crate::EMPLOYEE_SYNCED {
        let (emp, name, dept) = match (s(&d, "empNo"), s(&d, "name"), s(&d, "deptCode")) {
            (Some(a), Some(b), Some(c)) => (a, b, c),
            _ => return Err(fail(StatusCode::BAD_REQUEST, "Invalid HRP employee", "empNo, name, deptCode required")),
        };
        sqlx::query("insert into amp.hr_user_sync(emp_no,name,dept_code,position_title,email,status,company_code,keycloak_user_id,source_version,synced_at)
                     values($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
                     on conflict(emp_no) do update set name=excluded.name,dept_code=excluded.dept_code,position_title=excluded.position_title,
                       email=excluded.email,status=excluded.status,company_code=excluded.company_code,keycloak_user_id=excluded.keycloak_user_id,
                       source_version=excluded.source_version,synced_at=now()
                     where amp.hr_user_sync.source_version <= excluded.source_version")
            .bind(emp).bind(name).bind(dept).bind(s(&d, "positionTitle")).bind(s(&d, "email"))
            .bind(s(&d, "status").unwrap_or("ACTIVE")).bind(company).bind(s(&d, "keycloakUserId")).bind(version)
            .execute(&mut *tx).await.map_err(db)?.rows_affected()
    } else {
        let (code, name) = match (s(&d, "deptCode"), s(&d, "deptName")) {
            (Some(a), Some(b)) => (a, b),
            _ => return Err(fail(StatusCode::BAD_REQUEST, "Invalid HRP department", "deptCode, deptName required")),
        };
        sqlx::query("insert into amp.hr_dept_sync(dept_code,dept_name,parent_dept_code,dept_level,is_active,company_code,source_version,synced_at)
                     values($1,$2,$3,$4,$5,$6,$7,now())
                     on conflict(dept_code) do update set dept_name=excluded.dept_name,parent_dept_code=excluded.parent_dept_code,
                       dept_level=excluded.dept_level,is_active=excluded.is_active,company_code=excluded.company_code,
                       source_version=excluded.source_version,synced_at=now()
                     where amp.hr_dept_sync.source_version <= excluded.source_version")
            .bind(code).bind(name).bind(s(&d, "parentDeptCode"))
            .bind(d.get("deptLevel").and_then(Value::as_i64).unwrap_or(1) as i32)
            .bind(d.get("isActive").and_then(Value::as_bool).unwrap_or(true)).bind(company).bind(version)
            .execute(&mut *tx).await.map_err(db)?.rows_affected()
    };
    tx.commit().await.map_err(db)?;
    Ok(Json(json!({"status": if applied == 1 { "APPLIED" } else { "NOOP_STALE" }, "eventId": id})))
}

pub async fn employee_synced(State(a): State<App>, h: HeaderMap, Json(e): Json<Value>) -> Result<Json<Value>, Response> {
    apply(&a, &h, &e, crate::EMPLOYEE_SYNCED).await
}

pub async fn department_synced(State(a): State<App>, h: HeaderMap, Json(e): Json<Value>) -> Result<Json<Value>, Response> {
    apply(&a, &h, &e, crate::DEPARTMENT_SYNCED).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_accepts_valid_and_rejects_wrong_type_or_missing_data() {
        let ok = json!({"id":"e1","type":crate::EMPLOYEE_SYNCED,"data":{"empNo":"EMP-1","version":5}});
        let (id, d, v) = parse(&ok, crate::EMPLOYEE_SYNCED).unwrap();
        assert_eq!((id.as_str(), v), ("e1", 5));
        assert_eq!(d["empNo"], "EMP-1");
        assert!(parse(&ok, crate::DEPARTMENT_SYNCED).is_err());
        assert!(parse(&json!({"id":"e2","type":crate::EMPLOYEE_SYNCED}), crate::EMPLOYEE_SYNCED).is_err());
        assert!(parse(&json!({"type":crate::EMPLOYEE_SYNCED,"data":{}}), crate::EMPLOYEE_SYNCED).is_err());
    }
}
