#![allow(unused_crate_dependencies)]
// AX-AMP 운영관리 API와 HRP 동기화·위임·라이선스 처리를 제공한다.
mod auth;
use std::env;
use axum::{extract::{Request, State},http::StatusCode,middleware::{self,Next},response::{IntoResponse,Response},routing::{get,post},Json,Router};
use chrono::{DateTime,Utc}; use serde::{Deserialize,Serialize}; use serde_json::{json,Value}; use sqlx::{postgres::PgPoolOptions,PgPool,Row}; use tower_http::{cors::CorsLayer,trace::TraceLayer}; use uuid::Uuid;
const PORT:u16=4120;
#[derive(Clone)]struct Cfg{port:u16,issuer:String,hrp_api:String,hrp_token:Option<String>} #[derive(Clone)]struct App{cfg:Cfg,pool:PgPool,http:reqwest::Client,jwks:auth::JwksCache} #[derive(Serialize)]struct Ready{success:bool,service:&'static str,status:&'static str} #[derive(Serialize)]struct Problem{r#type:&'static str,title:&'static str,status:u16,detail:&'static str}
#[derive(Deserialize)]struct Delegation{#[serde(rename="delegatorId")]delegator:String,#[serde(rename="delegateeId")]delegatee:String,#[serde(rename="validFrom")]from:DateTime<Utc>,#[serde(rename="validTo")]to:DateTime<Utc>,scope:Option<String>,#[serde(rename="approvalLimitAmount")]limit:Option<f64>} #[derive(Deserialize)]struct Revoke{#[serde(rename="idleThresholdDays")]days:i32}
fn fail(s:StatusCode,t:&'static str,d:&'static str)->Response{(s,Json(Problem{r#type:"about:blank",title:t,status:s.as_u16(),detail:d})).into_response()} fn cfg()->Cfg{Cfg{port:env::var("PORT").ok().and_then(|x|x.parse().ok()).unwrap_or(PORT),issuer:env::var("KEYCLOAK_ISSUER").unwrap_or_else(|_|"http://localhost:8081/realms/ax-enterprise".into()),hrp_api:env::var("AXEP_HRP_API_URL").unwrap_or_else(|_|"http://127.0.0.1:4130/api/v1/hrp".into()),hrp_token:env::var("AXEP_HRP_SERVICE_TOKEN").ok()}}
async fn ready()->Json<Ready>{Json(Ready{success:true,service:"ax-amp",status:"ready"})}
async fn guard(State(app): State<App>, mut req: Request, next: Next) -> Response {
    let token = req.headers().get("authorization").and_then(|h| h.to_str().ok()).and_then(|h| h.strip_prefix("Bearer "));
    let verified = async { let token = token.ok_or("missing bearer token")?; let keys = app.jwks.load(&app.http, &app.cfg.issuer).await?; auth::verify(token, &app.cfg.issuer, &keys) }.await;
    match verified { Ok(claims) => { req.extensions_mut().insert(claims); next.run(req).await }, Err(_) => fail(StatusCode::UNAUTHORIZED, "Unauthorized", "valid Bearer JWT required") }
}
async fn hrp_get(app:&App,path:&str)->Result<Value,Response>{let token=app.cfg.hrp_token.as_deref().ok_or_else(||fail(StatusCode::SERVICE_UNAVAILABLE,"Integration unavailable","AXEP_HRP_SERVICE_TOKEN is required"))?;let response=app.http.get(format!("{}{}",app.cfg.hrp_api,path)).bearer_auth(token).send().await.map_err(|_|fail(StatusCode::BAD_GATEWAY,"Integration unavailable","AX-HRP API request failed"))?;if !response.status().is_success(){return Err(fail(StatusCode::BAD_GATEWAY,"Integration unavailable","AX-HRP API rejected the request"))}response.json().await.map_err(|_|fail(StatusCode::BAD_GATEWAY,"Integration unavailable","AX-HRP API returned invalid JSON"))}
async fn employee_name(app:&App,emp_no:&str)->Result<String,Response>{let body=hrp_get(app,&format!("/employees?empNo={emp_no}")).await?;body.get("data").and_then(Value::as_array).and_then(|v|v.first()).and_then(|v|v.get("name")).and_then(Value::as_str).map(str::to_owned).ok_or_else(||fail(StatusCode::NOT_FOUND,"Not found","employee does not exist"))}
async fn sync(State(app):State<App>)->Result<Json<Value>,Response>{
    let body=hrp_get(&app,"/employees?status=ACTIVE").await?;
    let list=body.get("data").and_then(Value::as_array).cloned().unwrap_or_default();
    let _=sqlx::query("create schema if not exists amp").execute(&app.pool).await;
    let _=sqlx::query("create table if not exists amp.hr_user_sync(emp_no varchar(50) primary key,name varchar(100) not null,dept_code varchar(50) not null,position_title varchar(100),email varchar(200),status varchar(20) not null default 'ACTIVE',synced_at timestamptz not null default now())").execute(&app.pool).await;
    let mes_url=env::var("MES_HRP_SYNC_URL").unwrap_or_else(|_|"http://127.0.0.1:4000/api/internal/events/hrp-employee-synced".into());
    let secret=env::var("INTERNAL_EVENT_SECRET").unwrap_or_default();
    let mut new_joined=0usize; let mut dept_moved=0usize; let mut mes_synced=0usize;
    for emp in &list {
        let emp_no=emp.get("empNo").and_then(Value::as_str).unwrap_or("");
        let name=emp.get("name").and_then(Value::as_str).unwrap_or("");
        let dept=emp.get("deptCode").and_then(Value::as_str).unwrap_or("");
        if emp_no.is_empty() || name.is_empty() { continue; }
        let pos=emp.get("positionTitle").and_then(Value::as_str);
        let email=emp.get("email").and_then(Value::as_str);
        let status=emp.get("status").and_then(Value::as_str).unwrap_or("ACTIVE");
        let prev:Option<String>=sqlx::query_scalar("select dept_code from amp.hr_user_sync where emp_no=$1").bind(emp_no).fetch_optional(&app.pool).await.unwrap_or(None);
        match prev.as_deref() { None => new_joined+=1, Some(d) if d!=dept => dept_moved+=1, _ => {} }
        let _=sqlx::query("insert into amp.hr_user_sync(emp_no,name,dept_code,position_title,email,status,synced_at) values($1,$2,$3,$4,$5,$6,now()) on conflict(emp_no) do update set name=excluded.name,dept_code=excluded.dept_code,position_title=excluded.position_title,email=excluded.email,status=excluded.status,synced_at=now()").bind(emp_no).bind(name).bind(dept).bind(pos).bind(email).bind(status).execute(&app.pool).await;
        let ev=json!({"specversion":"1.0","id":Uuid::new_v4().to_string(),"source":"/domains/hrp","type":"com.ax.hrp.employee.synced.v1","time":Utc::now(),"datacontenttype":"application/json","data":{"companyCode":"AX","empNo":emp_no,"name":name,"deptCode":dept,"positionTitle":pos,"email":email,"status":status,"syncedAt":Utc::now()}});
        let mut req=app.http.post(&mes_url).json(&ev);
        if !secret.is_empty() { req=req.header("x-internal-event-secret",&secret); }
        if req.send().await.map(|r|r.status().is_success()).unwrap_or(false) { mes_synced+=1; }
    }
    Ok(Json(json!({"success":true,"syncedUsers":list.len(),"newJoined":new_joined,"departmentMoved":dept_moved,"mesSynced":mes_synced,"syncedAt":Utc::now()})))
}
async fn delegate(State(app):State<App>,Json(v):Json<Delegation>)->Result<(StatusCode,Json<Value>),Response>{if v.from>=v.to{return Err(fail(StatusCode::BAD_REQUEST,"Invalid request","validFrom must precede validTo"));}let dn=employee_name(&app,&v.delegator).await?;let en=employee_name(&app,&v.delegatee).await?;let id=Uuid::new_v4();sqlx::query("insert into amp.workflow_delegations(delegation_id,delegator_id,delegator_name,delegatee_id,delegatee_name,valid_from,valid_to,scope,approval_limit_amount) values($1,$2,$3,$4,$5,$6,$7,$8,$9)").bind(id).bind(&v.delegator).bind(&dn).bind(&v.delegatee).bind(&en).bind(v.from).bind(v.to).bind(v.scope.unwrap_or_else(||"ALL_UNDER_LIMIT".into())).bind(v.limit).execute(&app.pool).await.map_err(|_|fail(StatusCode::SERVICE_UNAVAILABLE,"Database unavailable","delegation write failed"))?;Ok((StatusCode::CREATED,Json(json!({"success":true,"data":{"delegationId":id,"delegatorId":v.delegator,"delegateeId":v.delegatee}}))))}
async fn revoke(State(app):State<App>,Json(v):Json<Revoke>)->Result<Json<Value>,Response>{if v.days<1{return Err(fail(StatusCode::BAD_REQUEST,"Invalid request","idleThresholdDays must be positive"));}let rows=sqlx::query("update amp.license_tracking set status='REVOKED' where status='ACTIVE' and idle_days >= $1 returning user_id,monthly_cost_krw").bind(v.days).fetch_all(&app.pool).await.map_err(|_|fail(StatusCode::SERVICE_UNAVAILABLE,"Database unavailable","license update failed"))?;let saved:i32=rows.iter().map(|r|r.get::<i32,_>("monthly_cost_krw")).sum();let users:Vec<String>=rows.iter().map(|r|r.get("user_id")).collect();Ok(Json(json!({"success":true,"revokedCount":users.len(),"monthlyCostSavedKrw":saved,"revokedUsers":users})))}
#[tokio::main]async fn main(){tracing_subscriber::fmt::init();let c=cfg();let pool=PgPoolOptions::new().max_connections(10).connect(&env::var("DATABASE_URL").expect("DATABASE_URL is required")).await.expect("AX-AMP database connection failed");let port=c.port;let state=App{cfg:c,http:reqwest::Client::new(),jwks:auth::JwksCache::new(),pool};let secured=Router::new().route("/api/v1/amp/users/sync-hr",post(sync)).route("/api/v1/amp/workflows/delegations",post(delegate)).route("/api/v1/amp/licenses/revoke-idle",post(revoke)).route_layer(middleware::from_fn_with_state(state.clone(),guard));let router=Router::new().route("/api/v1/health/ready",get(ready)).merge(secured).layer(CorsLayer::permissive()).layer(TraceLayer::new_for_http()).with_state(state);let l=tokio::net::TcpListener::bind(("127.0.0.1",port)).await.expect("AX-AMP port bind failed");axum::serve(l,router).await.expect("AX-AMP server failed")}
#[cfg(test)]mod tests{use super::*;#[test]fn approved_port(){assert_eq!(PORT,4120)}}
