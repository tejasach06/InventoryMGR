use axum::{body::Body, extract::{FromRequest, FromRequestParts, Multipart, Path, Request, State}, http::{header, HeaderValue, StatusCode}, response::{IntoResponse, Response}, Json};
use chrono::{DateTime, Timelike, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{Connection, PgConnection};
use std::{path::{Path as FsPath, PathBuf}, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command};
use uuid::Uuid;
use crate::api::deps::{block_restore_auth, clear_auth_cookies, invalidate_sessions, RESTORE_AUTH_MARKER, Admin, ApiError, AppState, Csrf};
use super::{db_error, setting};

const LOCK_KEY: i64 = 8_273_641_905;
const MAX_UPLOAD: u64 = 2 * 1024 * 1024 * 1024;
const INSTANCE_LOCK_KEY: i64 = 8_273_641_906;

pub async fn initialize_backups(state: &AppState) -> Result<PgConnection, ApiError> {
    let mut owner = PgConnection::connect(&state.settings.database_url).await.map_err(db_error)?;
    let acquired: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
        .bind(INSTANCE_LOCK_KEY).fetch_one(&mut owner).await.map_err(db_error)?;
    if !acquired {
        return Err(ApiError::internal_public("Another InventoryMGR instance owns this database; stop it before starting a replacement"));
    }
    let live_oid: i64 = sqlx::query_scalar("SELECT oid::bigint FROM pg_database WHERE datname=current_database()")
        .fetch_one(&mut owner).await.map_err(db_error)?;
    let candidates: Vec<String> = sqlx::query_scalar("SELECT datname FROM pg_database WHERE datdba=(SELECT oid FROM pg_roles WHERE rolname=current_user)")
        .fetch_all(&mut owner).await.map_err(db_error)?;
    for name in candidates.into_iter().filter(|name| staging_name_matches(name, live_oid)) {
        sqlx::query(sqlx::AssertSqlSafe(format!("DROP DATABASE IF EXISTS {name} WITH (FORCE)")))
            .execute(&mut owner).await.map_err(db_error)?;
    }
    let directory = writable_directory(state).await?;
    let interrupted: Vec<Option<String>> = sqlx::query_scalar("SELECT filename FROM backup_jobs WHERE status='running'")
        .fetch_all(&state.pool).await.map_err(db_error)?;
    for name in interrupted.into_iter().flatten().filter(|name| valid_filename(name)) {
        match tokio::fs::remove_file(directory.join(format!("{name}.partial"))).await {
            Ok(()) => {},
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
            Err(error) => return Err(ApiError::internal(error.to_string())),
        }
    }
    sqlx::query("UPDATE backup_jobs SET status='failed',error='Backup interrupted by application shutdown',finished_at=now() WHERE status='running'")
        .execute(&state.pool).await.map_err(db_error)?;
    Ok(owner)
}

fn staging_name_matches(name: &str, live_oid: i64) -> bool {
    name.strip_prefix(&format!("im_restore_{live_oid}_")).is_some_and(|suffix|
        suffix.len() == 32 && suffix.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)))
}

fn valid_filename(name: &str) -> bool {
    let Some(rest)=name.strip_prefix("inventorymgr-") else { return false; };
    let Some(rest)=rest.strip_suffix(".dump") else { return false; };
    let (timestamp, suffix) = match rest.split_once('-') { Some(parts) => parts, None => return false };
    let kind = match suffix.split_once('-') {
        Some((kind, unique)) if unique.len()==32 && unique.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) => kind,
        Some(_) => return false,
        None => suffix,
    };
    if kind.is_empty() || !kind.bytes().all(|c| c.is_ascii_lowercase() || c==b'_') { return false; }
    let bytes=timestamp.as_bytes();
    bytes.len()==16 && bytes.get(8)==Some(&b'T') && bytes.get(15)==Some(&b'Z')
        && bytes[..8].iter().chain(bytes[9..15].iter()).all(u8::is_ascii_digit)
}
/// Creates (or truncates) a file readable by the service user only; pg_dump then writes into it.
async fn private_file(path: &FsPath) -> std::io::Result<()> {
    let mut options=tokio::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    options.mode(0o600);
    options.open(path).await.map(drop)
}
async fn directory(state: &AppState) -> Result<PathBuf,ApiError> {
    let path=PathBuf::from(&state.settings.backup_dir);
    let mut builder=tokio::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    builder.mode(0o700);
    builder.create(&path).await.map_err(|e|ApiError::internal(format!("Backup directory {} is not writable: {e}",path.display())))?;
    tokio::fs::canonicalize(path).await.map_err(|e|ApiError::internal(e.to_string()))
}
async fn writable_directory(state: &AppState) -> Result<PathBuf,ApiError> {
    let directory=directory(state).await?;
    let probe=TempFile(directory.join(format!(".write-check-{}",Uuid::new_v4())));
    let file=tokio::fs::OpenOptions::new().write(true).create_new(true).open(&probe.0).await
        .map_err(|e|ApiError::internal_public(format!("Backup directory {} is not writable. Fix ownership on the host mount or set BACKUP_DIR to a writable path: {e}",directory.display())))?;
    drop(file);
    drop(probe);
    Ok(directory)
}
async fn resolve(state: &AppState,name: &str) -> Result<PathBuf,ApiError> {
    if !valid_filename(name) { return Err(ApiError::not_found("Backup not found")); }
    let path=directory(state).await?.join(name);
    if !tokio::fs::metadata(&path).await.is_ok_and(|m|m.is_file()) { return Err(ApiError::not_found("Backup not found")); }
    Ok(path)
}
async fn files(state: &AppState) -> Result<Vec<Value>,ApiError> {
    let mut directory=tokio::fs::read_dir(directory(state).await?).await.map_err(|e|ApiError::internal(e.to_string()))?;
    let mut files=Vec::new();
    while let Some(entry)=directory.next_entry().await.map_err(|e|ApiError::internal(e.to_string()))? {
        let name=entry.file_name().to_string_lossy().into_owned();
        if !valid_filename(&name) { continue; }
        if let Ok(metadata)=entry.metadata().await { if metadata.is_file() { if let Ok(modified)=metadata.modified() {
            let created: DateTime<Utc>=modified.into();
            files.push(json!({"name":name,"size_bytes":metadata.len(),"created_at":created}));
        } } }
    }
    files.sort_by(|a,b| b["created_at"].as_str().cmp(&a["created_at"].as_str()));
    Ok(files)
}
async fn backup_settings(state: &AppState) -> Result<Value,ApiError> {
    let enabled=matches!(setting(&state.pool,"backup_schedule_enabled","false").await?.trim().to_lowercase().as_str(),"true"|"1"|"yes");
    let hour=setting(&state.pool,"backup_schedule_hour_utc","2").await?.parse::<i64>().ok().filter(|v|(0..=23).contains(v)).unwrap_or(2);
    let retention=setting(&state.pool,"backup_retention","7").await?.parse::<i64>().ok().filter(|v|*v>=1).unwrap_or(7);
    Ok(json!({"enabled":enabled,"hour_utc":hour,"retention":retention}))
}
async fn prune(state: &AppState) -> Result<(),ApiError> {
    let retention=backup_settings(state).await?["retention"].as_u64().unwrap_or(7) as usize;
    let directory=directory(state).await?;
    let candidates=files(state).await?;
    let running: Vec<String>=sqlx::query_scalar("SELECT filename FROM backup_jobs WHERE status='running' AND filename IS NOT NULL").fetch_all(&state.pool).await.map_err(db_error)?;
    for entry in candidates.into_iter().filter(|entry| !running.iter().any(|name|entry["name"].as_str()==Some(name.as_str()))).skip(retention) { if let Some(name)=entry["name"].as_str() { let _=tokio::fs::remove_file(directory.join(name)).await; } }
    Ok(())
}
fn executable(state: &AppState,command: &str) -> PathBuf { if state.settings.pg_bin_dir.is_empty() { command.into() } else { FsPath::new(&state.settings.pg_bin_dir).join(command) } }
fn stderr_tail(bytes: &[u8]) -> String { String::from_utf8_lossy(bytes).chars().rev().take(2000).collect::<String>().chars().rev().collect() }
/// Splits a libpq URL into a password-free URL (safe for argv) and the password, which belongs in PGPASSWORD only.
fn split_password(database_url: &str) -> Result<(String, Option<String>), ApiError> {
    let mut url = url::Url::parse(database_url).map_err(|e| ApiError::internal(e.to_string()))?;
    let mut password = url.password().map(percent_decode);
    url.set_password(None).map_err(|_| ApiError::internal("database URL cannot carry a password"))?;
    let (kept, from_query): (Vec<_>, Vec<_>) = url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).partition(|(k, _)| k != "password");
    if let Some((_, value)) = from_query.into_iter().next() { password = Some(value); }
    if url.query().is_some() {
        url.set_query(None);
        if !kept.is_empty() { url.query_pairs_mut().extend_pairs(&kept); }
    }
    Ok((url.into(), password))
}
fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = bytes.get(i + 1..i + 3).and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
        match (bytes[i], hex) {
            (b'%', Some(byte)) => { out.push(byte); i += 3; },
            (byte, _) => { out.push(byte); i += 1; },
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}
/// Builds a pg client command whose connection URL is password-free; the password travels in the child environment only.
fn pg_command(state: &AppState, tool: &str, database_url: &str) -> Result<(Command, String), ApiError> {
    let (url, password) = split_password(database_url)?;
    let mut command = Command::new(executable(state, tool));
    if let Some(password) = password { command.env("PGPASSWORD", password); }
    Ok((command, url))
}
async fn run(command: &mut Command,seconds: u64,name: &str) -> Result<std::process::Output,ApiError> {
    command.kill_on_drop(true);
    tokio::time::timeout(Duration::from_secs(seconds),command.output()).await
        .map_err(|_|ApiError::internal_public(format!("{name} timed out after {seconds} seconds")))?
        .map_err(|e|ApiError::internal_public(if e.kind()==std::io::ErrorKind::NotFound { format!("{name} not found on system PATH") } else { e.to_string() }))
}
async fn job(state: &AppState,id: Uuid) -> Result<Value,ApiError> {
    sqlx::query_scalar("SELECT to_jsonb(j) FROM backup_jobs j WHERE id=$1").bind(id).fetch_one(&state.pool).await.map_err(db_error)
}
fn backup_filename(now: DateTime<Utc>, kind: &str, id: Uuid) -> String {
    format!("inventorymgr-{}-{kind}-{}.dump",now.format("%Y%m%dT%H%M%SZ"),id.simple())
}
async fn dump(state: &AppState,kind: &str,user: Option<Uuid>) -> Result<Value,ApiError> {
    let now=Utc::now();
    let id=Uuid::new_v4();
    let name=backup_filename(now,kind,id);
    let path=writable_directory(state).await?.join(&name);
    let partial = TempFile(path.with_extension("dump.partial"));
    sqlx::query("INSERT INTO backup_jobs(id,kind,status,filename,user_id,started_at) VALUES($1,$2,'running',$3,$4,$5)")
        .bind(id).bind(kind).bind(name).bind(user).bind(now).execute(&state.pool).await.map_err(db_error)?;
    private_file(&partial.0).await.map_err(|e|ApiError::internal(e.to_string()))?;
    let (mut command,url)=pg_command(state,"pg_dump",&state.settings.database_url)?;
    let outcome=run(command.arg("--format=custom").arg("--no-owner").arg("--no-privileges").arg(format!("--file={}",partial.0.display())).arg(url),3600,"pg_dump").await;
    let error=match outcome { Ok(output) if output.status.success()=>None, Ok(output)=>Some({let msg=stderr_tail(&output.stderr); if msg.is_empty(){format!("pg_dump exited with code {}",output.status)}else{msg}}), Err(e)=>Some(e.message) };
    if let Some(message)=error {
        let _=tokio::fs::remove_file(&path).await;
        sqlx::query("UPDATE backup_jobs SET status='failed',error=$2,finished_at=now() WHERE id=$1").bind(id).bind(&message).execute(&state.pool).await.map_err(db_error)?;
        return Err(ApiError::internal(message));
    }
    let size=tokio::fs::metadata(&partial.0).await.map_err(|e|ApiError::internal(e.to_string()))?.len() as i64;
    tokio::fs::rename(&partial.0, &path).await.map_err(|e|ApiError::internal(e.to_string()))?;
    sqlx::query("UPDATE backup_jobs SET status='success',size_bytes=$2,finished_at=now() WHERE id=$1").bind(id).bind(size).execute(&state.pool).await.map_err(db_error)?;
    job(state,id).await
}
pub async fn overview(State(state): State<AppState>, _: Admin) -> Result<Json<Value>,ApiError> {
    let jobs: Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(j) FROM backup_jobs j ORDER BY started_at DESC LIMIT 20").fetch_all(&state.pool).await.map_err(db_error)?;
    Ok(Json(json!({"backups":files(&state).await?,"jobs":jobs,"settings":backup_settings(&state).await?})))
}
pub async fn create(State(state): State<AppState>,user: Admin, _: Csrf) -> Result<(StatusCode,Json<Value>),ApiError> {
    let result=dump(&state,"manual",Some(user.0.id)).await?;
    prune(&state).await?;
    Ok((StatusCode::CREATED,Json(result)))
}
pub async fn download(State(state): State<AppState>,_: Admin,Path(name): Path<String>) -> Result<Response,ApiError> {
    let path=resolve(&state,&name).await?;
    let file=tokio::fs::File::open(path).await.map_err(|e|ApiError::internal(e.to_string()))?;
    let length=file.metadata().await.map_err(|e|ApiError::internal(e.to_string()))?.len();
    let mut response=Body::from_stream(tokio_util::io::ReaderStream::new(file)).into_response();
    response.headers_mut().insert(header::CONTENT_TYPE,HeaderValue::from_static("application/octet-stream"));
    response.headers_mut().insert(header::CONTENT_DISPOSITION,HeaderValue::from_str(&format!("attachment; filename=\"{name}\"")).map_err(|e|ApiError::internal(e.to_string()))?);
    response.headers_mut().insert(header::CONTENT_LENGTH,HeaderValue::from(length));
    Ok(response)
}
pub async fn delete(State(state): State<AppState>,_: Admin,_: Csrf,Path(name): Path<String>) -> Result<StatusCode,ApiError> {
    tokio::fs::remove_file(resolve(&state,&name).await?).await.map_err(|e|ApiError::internal(e.to_string()))?;
    Ok(StatusCode::NO_CONTENT)
}
#[derive(Deserialize)]
pub struct SettingsUpdate { enabled: Option<bool>,hour_utc: Option<i64>,retention: Option<i64> }
pub async fn settings(State(state): State<AppState>,_: Admin,_: Csrf,Json(payload): Json<SettingsUpdate>) -> Result<Json<Value>,ApiError> {
    if payload.hour_utc.is_some_and(|v| !(0..=23).contains(&v)) || payload.retention.is_some_and(|v| !(1..=365).contains(&v)) {
        return Err(ApiError::new(StatusCode::UNPROCESSABLE_ENTITY,"hour_utc must be 0–23 and retention must be 1–365"));
    }
    let mut tx=state.pool.begin().await.map_err(db_error)?;
    for (key,value) in [("backup_schedule_enabled",payload.enabled.map(|v|v.to_string())),("backup_schedule_hour_utc",payload.hour_utc.map(|v|v.to_string())),("backup_retention",payload.retention.map(|v|v.to_string()))] {
        if let Some(value)=value { sqlx::query("INSERT INTO app_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value").bind(key).bind(value).execute(&mut *tx).await.map_err(db_error)?; }
    }

    tx.commit().await.map_err(db_error)?;
    Ok(Json(backup_settings(&state).await?))
}
struct TempFile(PathBuf);
impl Drop for TempFile { fn drop(&mut self) { let _=std::fs::remove_file(&self.0); } }

struct StagingDatabase {
    name: String,
    owner: Option<PgConnection>,
}
impl StagingDatabase {
    async fn remove(&mut self) -> Result<(), ApiError> {
        if let Some(owner) = self.owner.as_mut() {
            sqlx::query(sqlx::AssertSqlSafe(format!("DROP DATABASE IF EXISTS {} WITH (FORCE)", self.name)))
                .execute(owner).await.map_err(db_error)?;
        }
        self.owner = None;
        Ok(())
    }
}
impl Drop for StagingDatabase {
    fn drop(&mut self) {
        if let Some(mut owner) = self.owner.take() {
            let name = std::mem::take(&mut self.name);
            tokio::spawn(async move {
                if let Err(error) = sqlx::query(sqlx::AssertSqlSafe(format!("DROP DATABASE IF EXISTS {name} WITH (FORCE)"))).execute(&mut owner).await {
                    tracing::error!(%error, database=%name, "Failed to remove restore staging database");
                }
            });
        }
    }
}
async fn stage_archive(state: &AppState, archive: &FsPath) -> Result<TempFile, ApiError> {
    let mut url = url::Url::parse(&state.settings.database_url).map_err(|e|ApiError::internal(e.to_string()))?;
    let live_oid: i64 = sqlx::query_scalar("SELECT oid::bigint FROM pg_database WHERE datname=current_database()")
        .fetch_one(&state.pool).await.map_err(db_error)?;
    let name = format!("im_restore_{live_oid}_{}", Uuid::new_v4().simple());
    let mut stage = StagingDatabase {
        name,
        owner: Some(PgConnection::connect(&state.settings.database_url).await.map_err(db_error)?),
    };
    sqlx::query(sqlx::AssertSqlSafe(format!("CREATE DATABASE {} TEMPLATE template0", stage.name)))
        .execute(stage.owner.as_mut().unwrap()).await.map_err(db_error)?;
    url.set_path(&stage.name);
    let (mut command, safe_url) = pg_command(state, "pg_restore", url.as_str())?;
    let validation = run(command
        .arg("--single-transaction").arg("--exit-on-error").arg("--no-owner").arg("--no-privileges")
        .arg(format!("--dbname={safe_url}")).arg(archive),3600,"pg_restore staging").await?;
    if !validation.status.success() {
        return Err(ApiError::bad_request(format!("Invalid backup archive: {}",stderr_tail(&validation.stderr))));
    }
    let pool = crate::db::create_pool(url.as_str()).await.map_err(db_error)?;
    let migration = async {
        let versioned: bool = sqlx::query_scalar("SELECT to_regclass('public.alembic_version') IS NOT NULL")
            .fetch_one(&pool).await?;
        if !versioned {
            return Err(sqlx::Error::Protocol("Backup has no recognized application schema".into()));
        }
        crate::db::migrate(&pool).await
    }.await;
    pool.close().await;
    migration.map_err(|e|ApiError::bad_request(format!("Incompatible backup schema: {e}")))?;
    let prepared = TempFile(std::env::temp_dir().join(format!("tmp{}.dump",Uuid::new_v4())));
    private_file(&prepared.0).await.map_err(|e|ApiError::internal(e.to_string()))?;
    let (mut command, safe_url) = pg_command(state, "pg_dump", url.as_str())?;
    let output = run(command
        .arg("--format=custom").arg("--no-owner").arg("--no-privileges")
        .arg(format!("--file={}",prepared.0.display())).arg(safe_url),3600,"pg_dump staging").await?;
    if !output.status.success() {
        return Err(ApiError::internal(format!("Cannot prepare staged backup: {}",stderr_tail(&output.stderr))));
    }
    stage.remove().await?;
    Ok(prepared)
}
async fn drain_connections(state: &AppState) -> Result<(), ApiError> {
    let count = state.pool.size();
    let mut connections = Vec::with_capacity(count as usize);
    for _ in 0..count {
        connections.push(state.pool.acquire().await.map_err(db_error)?);
    }
    for connection in connections {

        connection.close().await.map_err(db_error)?;
    }
    Ok(())
}

#[axum::debug_handler(state = AppState)]
pub async fn restore(State(state): State<AppState>, request: Request) -> Result<Response,ApiError> {
    let (mut parts, body) = request.into_parts();
    let token = crate::api::deps::cookie(&parts, &state.settings.session_cookie_name)
        .ok_or_else(||ApiError::unauthorized("Not authenticated"))?;
    crate::core::security::decode_session_token(&token, &state.settings.jwt_secret)
        .map_err(|_|ApiError::unauthorized("Invalid session"))?;
    Csrf::from_request_parts(&mut parts, &state).await?;
    {
        let _shared = state.database_access.read().await;
        Admin::from_request_parts(&mut parts, &state).await?;
    }
    let mut authorization = parts.clone();
    let mut multipart = Multipart::from_request(Request::from_parts(parts, body), &state).await
        .map_err(|error|ApiError::new(error.status(), error.body_text()))?;
    let path=TempFile(std::env::temp_dir().join(format!("tmp{}.dump",Uuid::new_v4())));
    let mut upload_options=tokio::fs::OpenOptions::new();
    upload_options.write(true).create_new(true);
    #[cfg(unix)]
    upload_options.mode(0o600);
    let mut file=upload_options.open(&path.0).await.map_err(|e|ApiError::internal(e.to_string()))?;
    let mut confirm=None;
    let mut size=0u64;
    let mut has_file=false;
    let mut magic=Vec::with_capacity(5);
    let mut upload_error=None;
    while let Some(mut field)=multipart.next_field().await.map_err(|e|ApiError::bad_request(e.to_string()))? {
        match field.name() {
            Some("confirm")=>{
                let mut value = Vec::with_capacity(7);
                while let Some(chunk)=field.chunk().await.map_err(|e|ApiError::bad_request(e.to_string()))? {
                    if value.len() + chunk.len() > 7 { return Err(ApiError::bad_request("Type RESTORE to confirm")); }
                    value.extend_from_slice(&chunk);
                }
                confirm=Some(String::from_utf8(value).map_err(|_|ApiError::bad_request("Type RESTORE to confirm"))?);
            },
            Some("file")=>{
                if has_file { return Err(ApiError::bad_request("Only one backup archive may be uploaded")); }
                has_file=true;
                while let Some(chunk)=field.chunk().await.map_err(|e|ApiError::bad_request(e.to_string()))? {
                    size+=chunk.len() as u64;
                    if size>MAX_UPLOAD && upload_error.is_none() { upload_error=Some(ApiError::new(StatusCode::PAYLOAD_TOO_LARGE,"Backup file exceeds 2 GiB")); }
                    let needed=5-magic.len();
                    magic.extend_from_slice(&chunk[..needed.min(chunk.len())]);
                    if upload_error.is_none() && (magic.len()<5 || magic==b"PGDMP") {
                        file.write_all(&chunk).await.map_err(|e|ApiError::internal(e.to_string()))?;
                    }
                }
            },
            _=>{},
        }
    }
    if confirm.as_deref()!=Some("RESTORE") { return Err(ApiError::bad_request("Type RESTORE to confirm")); }
    if !has_file || magic!=b"PGDMP" { return Err(ApiError::bad_request("Not a pg_dump custom-format archive")); }
    if let Some(error)=upload_error { return Err(error); }
    file.flush().await.map_err(|e|ApiError::internal(e.to_string()))?;
    drop(file);
    let prepared = stage_archive(&state, &path.0).await?;
    let _exclusive = state.database_access.write().await;
    let user = Admin::from_request_parts(&mut authorization, &state).await?;
    Csrf::from_request_parts(&mut authorization, &state).await?;
    dump(&state,"pre_restore",Some(user.0.id)).await?;
    drain_connections(&state).await?;
    let started=Utc::now();
    invalidate_sessions(&state.pool).await?;
    let marker=writable_directory(&state).await?.join(RESTORE_AUTH_MARKER);
    let guard=tokio::fs::OpenOptions::new().write(true).create_new(true).open(&marker).await.map_err(|e|ApiError::internal(e.to_string()))?;
    guard.sync_all().await.map_err(|e|ApiError::internal(e.to_string()))?;
    drop(guard);
    block_restore_auth(true);
    let (mut command,safe_url)=pg_command(&state,"pg_restore",&state.settings.database_url)?;
    let outcome=run(command.arg("--single-transaction").arg("--exit-on-error").arg("--clean").arg("--if-exists").arg("--no-owner").arg("--no-privileges").arg(format!("--dbname={safe_url}")).arg(&prepared.0),3600,"pg_restore").await;
    let error=match outcome {
        Ok(output) if output.status.success()=>None,
        Ok(output)=>Some(format!("pg_restore failed ({}): {}",output.status,stderr_tail(&output.stderr))),
        Err(error)=>Some(error.message),
    };
    drain_connections(&state).await?;
    crate::db::migrate(&state.pool).await.map_err(|e|ApiError::internal(format!("Database migration failed: {e}")))?;
    invalidate_sessions(&state.pool).await?;
    tokio::fs::remove_file(marker).await.map_err(|e|ApiError::internal(e.to_string()))?;
    block_restore_auth(false);
    let id=Uuid::new_v4();
    sqlx::query("INSERT INTO backup_jobs(id,kind,status,filename,size_bytes,error,user_id,started_at,finished_at) VALUES($1,'restore',$2,$3,$4,$5,(SELECT id FROM users WHERE id=$6),$7,now())")
        .bind(id).bind(if error.is_some() {"failed"} else {"success"}).bind(path.0.file_name().unwrap_or_default().to_string_lossy().as_ref()).bind(size as i64).bind(&error).bind(user.0.id).bind(started).execute(&state.pool).await.map_err(db_error)?;
    let mut response=match error {
        Some(message)=>ApiError::internal(message).into_response(),
        None=>Json(job(&state,id).await?).into_response(),
    };
    clear_auth_cookies(response.headers_mut(), &state.settings)?;
    Ok(response)
}

fn should_run(now: DateTime<Utc>,last: Option<DateTime<Utc>>,hour: u32) -> bool {
    last.is_none_or(|last| { let gap=now-last; gap>=chrono::Duration::hours(36) || (gap>=chrono::Duration::hours(23) && now.hour()==hour) })
}
async fn tick(state: &AppState) -> Result<(),ApiError> {
    let _shared = state.database_access.read().await;
    let settings=backup_settings(state).await?;
    if settings["enabled"]!=true { return Ok(()); }
    let mut connection=state.pool.acquire().await.map_err(db_error)?;
    connection.close_on_drop();
    let locked: bool=sqlx::query_scalar("SELECT pg_try_advisory_lock($1)").bind(LOCK_KEY).fetch_one(&mut *connection).await.map_err(db_error)?;
    if !locked { return Ok(()); }
    let last: Option<DateTime<Utc>>=sqlx::query_scalar("SELECT max(started_at) FROM backup_jobs WHERE kind IN('manual','scheduled') AND status='success'").fetch_one(&mut *connection).await.map_err(db_error)?;
    let result=if should_run(Utc::now(),last,settings["hour_utc"].as_u64().unwrap_or(2) as u32) {
        match dump(state,"scheduled",None).await { Ok(_)=>prune(state).await,Err(e)=>Err(e) }
    } else { Ok(()) };
    sqlx::query("SELECT pg_advisory_unlock($1)").bind(LOCK_KEY).execute(&mut *connection).await.map_err(db_error)?;
    result
}
pub async fn scheduler_loop(state: AppState) {
    loop {
        tokio::time::sleep(Duration::from_secs(300)).await;
        if let Err(error)=tick(&state).await { tracing::error!(error=%error.message,"Backup scheduler tick failed"); }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn staging_names_are_database_scoped_and_strict() {
        let suffix = "0123456789abcdef0123456789abcdef";
        assert!(staging_name_matches(&format!("im_restore_4294967295_{suffix}"), 4294967295));
        assert!(format!("im_restore_4294967295_{suffix}").len() < 63);
        for name in [
            format!("im_restore_42_{suffix}"),
            format!("im_restore_042_{suffix}"),
            format!("im_restore_43_{suffix}extra"),
            format!("im_restore_43_{}", suffix.to_uppercase()),
            "im_restore_43_unrelated".to_string(),
        ] {
            assert!(!staging_name_matches(&name, 43));
        }
    }
    #[test] fn database_password_is_split_from_the_url() {
        let (url,password)=split_password("postgresql://inv:p%40ss%2Fw0rd@db:5432/inventorymgr?sslmode=require").unwrap();
        assert_eq!(url,"postgresql://inv@db:5432/inventorymgr?sslmode=require");
        assert_eq!(password.as_deref(),Some("p@ss/w0rd"));
        let (url,password)=split_password("postgresql://inv@db/inventorymgr?password=secret&sslmode=require").unwrap();
        assert_eq!(url,"postgresql://inv@db/inventorymgr?sslmode=require");
        assert_eq!(password.as_deref(),Some("secret"));
        let (url,password)=split_password("postgresql://inventorymgr@127.0.0.1:54329/inventorymgr").unwrap();
        assert_eq!(url,"postgresql://inventorymgr@127.0.0.1:54329/inventorymgr");
        assert!(password.is_none());
        assert!(!split_password("postgresql://u:topsecret@h/d").unwrap().0.contains("topsecret"));
    }
    #[test] fn filenames_are_strict() {
        assert!(valid_filename("inventorymgr-20261009T120000Z-pre_restore.dump"));
        assert!(valid_filename("inventorymgr-20261009T120000Z-manual-0123456789abcdef0123456789abcdef.dump"));
        assert!(!valid_filename("inventorymgr-20261009T120000Z-manual-012345.dump"));
        assert!(!valid_filename("inventorymgr-20261009T120000Z-manual-../../bad.dump"));
        for name in ["../inventorymgr-20261009T120000Z-manual.dump","inventorymgr-20261009T120000Z-.dump","inventorymgr-20261009T120000Z-Manual.dump","inventorymgr-20261009T120000Z-manual.dump/extra"] {assert!(!valid_filename(name));}
    }
    #[test] fn same_second_backups_have_distinct_valid_names() {
        let now=DateTime::parse_from_rfc3339("2026-10-09T02:00:00Z").unwrap().with_timezone(&Utc);
        let first=backup_filename(now,"manual",Uuid::new_v4());
        let second=backup_filename(now,"manual",Uuid::new_v4());
        assert_ne!(first,second);
        assert!(valid_filename(&first));
        assert!(valid_filename(&second));
    }
    #[test] fn scheduler_matches_daily_rules() {
        let now=DateTime::parse_from_rfc3339("2026-10-09T02:00:00Z").unwrap().with_timezone(&Utc);
        assert!(should_run(now,None,2));
        assert!(!should_run(now,Some(now-chrono::Duration::hours(22)),2));
        assert!(should_run(now,Some(now-chrono::Duration::hours(23)),2));
        assert!(!should_run(now,Some(now-chrono::Duration::hours(25)),3));
        assert!(should_run(now,Some(now-chrono::Duration::hours(36)),3));
    }
    #[tokio::test]
    async fn restore_rejects_invalid_csrf_before_touching_database() {
        std::env::set_var("APP_ENV", "test");
        let settings = std::sync::Arc::new(crate::core::config::Settings::from_env());
        let state = AppState {
            pool: sqlx::postgres::PgPoolOptions::new()
                .connect_lazy("postgresql://localhost/unused")
                .unwrap(),
            settings: settings.clone(),
            database_access: std::sync::Arc::new(tokio::sync::RwLock::new(())),
        };
        let token = crate::core::security::create_session_token(
            &Uuid::new_v4().to_string(),
            "admin",
            "1",
            "cred",
            &settings.jwt_secret,
        )
        .unwrap();
        let request = Request::builder()
            .method("POST")
            .uri("/api/backups/restore")
            .header(
                header::COOKIE,
                format!(
                    "{}={token}; {}=expected-csrf",
                    settings.session_cookie_name, settings.csrf_cookie_name
                ),
            )
            .header("x-csrf-token", "wrong-csrf")
            .body(Body::empty())
            .unwrap();
        let err = restore(State(state), request).await.unwrap_err();
        assert_eq!(err.status, StatusCode::FORBIDDEN);
    }
}

