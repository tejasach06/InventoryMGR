use crate::{
    core::{
        config::Settings,
        security::{decode_session_token, verify_credential_fingerprint, verify_csrf_token},
    },
    models::user::User,
};
use axum::{
    body::HttpBody,
    extract::FromRequestParts,
    http::{header, request::Parts, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;
use sqlx::PgPool;
use std::sync::{Arc, Once, atomic::{AtomicBool, Ordering}};
use uuid::Uuid;
#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub settings: Arc<Settings>,
    pub database_access: Arc<tokio::sync::RwLock<()>>,
}
#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
    pub detail: Option<serde_json::Value>,
}
impl ApiError {
    pub fn invalid(message: impl Into<String>) -> Self { Self::new(StatusCode::UNPROCESSABLE_ENTITY, message) }
    pub fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
            detail: None,
        }
    }
    pub fn validation(errors: Vec<serde_json::Value>) -> Self {
        Self {
            status: StatusCode::UNPROCESSABLE_ENTITY,
            message: String::new(),
            detail: Some(json!(errors)),
        }
    }
    pub fn unauthorized(message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, message)
    }
    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, message)
    }
    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, message)
    }
    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, message)
    }
    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }
    /// 500 whose real cause (SQL, subprocess output, paths) is logged and never sent to the client.
    pub fn internal(message: impl Into<String>) -> Self {
        let reference = &Uuid::new_v4().simple().to_string()[..8];
        tracing::error!(%reference, error = %message.into(), "Internal server error");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, format!("Internal server error (ref: {reference})"))
    }
    /// 500 with a fixed, intentionally user-facing message.
    pub fn internal_public(message: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, message)
    }
}
pub(crate) const ACCENTS: &[&str] = &["orange", "blue", "violet", "emerald", "rose", "amber"];
pub(crate) fn db_error(e: sqlx::Error) -> ApiError {
    ApiError::internal(e.to_string())
}
pub(crate) fn clear_auth_cookies(headers: &mut HeaderMap, settings: &Settings) -> Result<(), ApiError> {
    let secure = if settings.secure_cookies { "; Secure" } else { "" };
    for (cookie, path, samesite) in [
        (settings.session_cookie_name.as_str(), "/", "Lax"),
        (settings.csrf_cookie_name.as_str(), "/", "Lax"),
        ("inventorymgr_refresh", "/api/auth/refresh", "Strict"),
    ] {
        let value = format!("{cookie}=; Path={path}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite={samesite}{secure}");
        headers.append(
            header::SET_COOKIE,
            HeaderValue::from_str(&value).map_err(|e| ApiError::internal(e.to_string()))?,
        );
    }
    Ok(())
}
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = if self.status == StatusCode::TOO_MANY_REQUESTS {
            json!({"error":self.message})
        } else {
            json!({"detail":self.detail.unwrap_or(json!(self.message))})
        };
        (self.status, Json(body)).into_response()
    }
}
impl From<crate::core::error::Error> for ApiError {
    fn from(error: crate::core::error::Error) -> Self {
        match error {
            crate::core::error::Error::Invalid(message) => Self::invalid(message),
            crate::core::error::Error::Internal(message) => Self::internal(message),
        }
    }
}
pub fn cookie(parts: &Parts, name: &str) -> Option<String> {
    header_cookie(&parts.headers, name)
}
pub fn header_cookie(headers: &axum::http::HeaderMap, name: &str) -> Option<String> {
    headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|c| {
            let (k, v) = c.trim().split_once('=')?;
            (k == name).then(|| v.to_owned())
        })
}
pub struct Csrf;
impl FromRequestParts<AppState> for Csrf {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let token = cookie(parts, &state.settings.session_cookie_name)
            .ok_or_else(|| ApiError::unauthorized("Not authenticated"))?;
        let provided = parts
            .headers
            .get("X-CSRF-Token")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if !verify_csrf_token(provided, &token, &state.settings.jwt_secret) {
            return Err(ApiError::forbidden("Invalid CSRF token"));
        }
        Ok(Self)
    }
}
pub struct AuthUser(pub User);
pub async fn user_from_claims(
    state: &AppState, sub: &str, credential: &str, generation: Option<&str>, iat: i64,
    invalid: &str,
) -> Result<User, ApiError> {
    let id = Uuid::parse_str(sub).map_err(|_| ApiError::unauthorized(invalid))?;
    let user=sqlx::query_as::<_,User>("SELECT id,email,password_hash,role,is_active,auth_source,preferences,created_at,updated_at FROM users WHERE id=$1").bind(id).fetch_optional(&state.pool).await.map_err(|e|ApiError::internal(e.to_string()))?.filter(|u|u.is_active).ok_or_else(||ApiError::unauthorized("Inactive or missing user"))?;
    if !verify_credential_fingerprint(
        credential, &user.id.to_string(), &user.auth_source,
        &user.password_hash, &state.settings.jwt_secret,
    ) {
        return Err(ApiError::unauthorized("Session invalidated"));
    }
    validate_session(state, user.id, generation, iat).await?;
    Ok(user)
}
impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let token = cookie(parts, &state.settings.session_cookie_name)
            .ok_or_else(|| ApiError::unauthorized("Not authenticated"))?;
        let c = decode_session_token(&token, &state.settings.jwt_secret)
            .map_err(|_| ApiError::unauthorized("Invalid session"))?;
        user_from_claims(state, &c.sub, &c.credential, c.generation.as_deref(), c.iat, "Invalid session")
            .await
            .map(Self)
    }
}
pub const RESTORE_AUTH_MARKER: &str = ".restore-auth-blocked";
static RESTORE_AUTH_INITIALIZED: Once = Once::new();
static RESTORE_AUTH_BLOCKED: AtomicBool = AtomicBool::new(false);
pub fn block_restore_auth(blocked: bool) {
    RESTORE_AUTH_BLOCKED.store(blocked, Ordering::SeqCst);
}
fn auth_available(state: &AppState) -> Result<(), ApiError> {
    RESTORE_AUTH_INITIALIZED.call_once(|| {
        let marker = std::path::Path::new(&state.settings.backup_dir).join(RESTORE_AUTH_MARKER);
        if marker.try_exists().unwrap_or(true) {
            block_restore_auth(true);
        }
    });
    if RESTORE_AUTH_BLOCKED.load(Ordering::SeqCst) {
        return Err(ApiError::unauthorized("Session invalidated; database recovery required"));
    }
    Ok(())
}
fn session_matches(token: Option<&str>, current: Option<&str>, issued: i64, epoch: i64) -> bool {
    match token {
        Some(generation) => current == Some(generation),
        None => epoch == 0 || issued > epoch,
    }
}
fn user_key(user: Uuid) -> String { format!("session_user_{user}") }
pub async fn validate_session(state: &AppState, user: Uuid, generation: Option<&str>, issued: i64) -> Result<(), ApiError> {
    auth_available(state)?;
    let settings: Vec<(String, String)> = sqlx::query_as("SELECT key,value FROM app_settings WHERE key IN ('session_generation','session_epoch',$1)")
        .bind(user_key(user)).fetch_all(&state.pool).await.map_err(|e| ApiError::internal(e.to_string()))?;
    let find = |name: &str| settings.iter().find(|(key,_)| key == name).map(|(_,value)| value.as_str());
    // A per-user nonce (set on logout) is appended; users who never logged out keep the plain global value.
    let current = find("session_generation").map(|g| match find(&user_key(user)) { Some(n) => format!("{g}:{n}"), None => g.to_owned() });
    let current = current.as_deref();
    let epoch = settings.iter().find(|(key,_)| key == "session_epoch").map(|(_,value)| value.parse::<i64>())
        .transpose().map_err(|_| ApiError::internal("Invalid session epoch"))?.unwrap_or(0);
    // Generationless legacy tokens cannot carry the nonce, so a logout must reject them too.
    let logged_out_legacy = generation.is_none() && find(&user_key(user)).is_some();
    if logged_out_legacy || !session_matches(generation,current,issued,epoch) {
        return Err(ApiError::unauthorized("Session invalidated"));
    }
    Ok(())
}
pub async fn session_generation(state: &AppState) -> Result<String, ApiError> {
    auth_available(state)?;
    let pool = &state.pool;
    if let Some(generation) = sqlx::query_scalar::<_, String>("SELECT value FROM app_settings WHERE key='session_generation'")
        .fetch_optional(pool).await.map_err(|e| ApiError::internal(e.to_string()))? {
        return Ok(generation);
    }
    sqlx::query("INSERT INTO app_settings(key,value) VALUES('session_generation',$1) ON CONFLICT(key) DO NOTHING")
        .bind(Uuid::new_v4().to_string()).execute(pool).await.map_err(|e| ApiError::internal(e.to_string()))?;
    sqlx::query_scalar("SELECT value FROM app_settings WHERE key='session_generation'")
        .fetch_one(pool).await.map_err(|e| ApiError::internal(e.to_string()))
}
pub async fn user_generation(state: &AppState, user: Uuid) -> Result<String, ApiError> {
    let global = session_generation(state).await?;
    let nonce = sqlx::query_scalar::<_, String>("SELECT value FROM app_settings WHERE key=$1")
        .bind(user_key(user)).fetch_optional(&state.pool).await.map_err(|e| ApiError::internal(e.to_string()))?;
    Ok(nonce.map_or(global.clone(), |n| format!("{global}:{n}")))
}
pub async fn revoke_user_sessions(pool: &PgPool, user: Uuid) -> Result<(), ApiError> {
    sqlx::query("INSERT INTO app_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value")
        .bind(user_key(user)).bind(Uuid::new_v4().to_string()).execute(pool).await.map_err(|e| ApiError::internal(e.to_string()))?;
    Ok(())
}
pub async fn invalidate_sessions(pool: &PgPool) -> Result<(), ApiError> {
    sqlx::query("INSERT INTO app_settings(key,value) VALUES('session_generation',$1),('session_epoch',$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value")
        .bind(Uuid::new_v4().to_string()).bind(chrono::Utc::now().timestamp().to_string())
        .execute(pool).await.map_err(|e| ApiError::internal(e.to_string()))?;
    Ok(())
}
pub struct RequireRole<const R: u8>(pub User);
impl<const R: u8> FromRequestParts<AppState> for RequireRole<R> {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let AuthUser(user) = AuthUser::from_request_parts(parts, state).await?;
        if user.role.rank() < R {
            return Err(ApiError::forbidden("Insufficient permissions"));
        }
        Ok(Self(user))
    }
}
pub type Viewer = RequireRole<1>;
pub type Editor = RequireRole<2>;
pub type Admin = RequireRole<3>;

#[derive(Clone, Copy)]
pub enum FieldKind {
    String,
    StrLen(usize, usize),
    Email,
    Password,
    Bool,
    Role,
    Accent,
    Int(i64, i64),
    Array,
}
pub trait JsonSchema: serde::de::DeserializeOwned + Send {
    const FIELDS: &'static [(&'static str, bool, FieldKind)];
    const NULLABLE: &'static [&'static str] = &[];
    fn extra_errors(_value: &mut serde_json::Value) -> Vec<serde_json::Value> {
        Vec::new()
    }
}
pub struct ValidatedJson<T>(pub T);
impl<T: JsonSchema> axum::extract::FromRequest<AppState> for ValidatedJson<T> {
    type Rejection = ApiError;
    async fn from_request(req: axum::extract::Request, state: &AppState) -> Result<Self, ApiError> {
        let empty_body = req.body().size_hint().upper() == Some(0);
        let Json(mut value) = Json::<serde_json::Value>::from_request(req, state)
            .await
            .map_err(|e| {
                if empty_body {
                    return ApiError::validation(vec![
                        json!({"type":"missing","loc":["body"],"msg":"Field required","input":null}),
                    ]);
                }
                ApiError::validation(vec![
                    json!({"type":"json_invalid","loc":["body"],"msg":e.body_text(),"input":{}}),
                ])
            })?;
        let mut errors = validate_fields(&mut value, T::FIELDS, T::NULLABLE, &[json!("body")]);
        if errors.is_empty() {
            errors.extend(T::extra_errors(&mut value));
        }
        if !errors.is_empty() {
            return Err(ApiError::validation(errors));
        }
        serde_json::from_value(value).map(Self).map_err(|e| {
            ApiError::validation(vec![
                json!({"type":"value_error","loc":["body"],"msg":e.to_string(),"input":{}}),
            ])
        })
    }
}
impl JsonSchema for serde_json::Value {
    const FIELDS: &'static [(&'static str, bool, FieldKind)] = &[];
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::FromRequest;
    #[test]
    fn core_errors_map_at_the_http_boundary() {
        let invalid = ApiError::from(crate::core::error::Error::Invalid("bad input".into()));
        assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(invalid.message, "bad input");
        assert!(invalid.detail.is_none());

        let internal = ApiError::from(crate::core::error::Error::Internal("database".into()));
        assert_eq!(internal.status, StatusCode::INTERNAL_SERVER_ERROR);
        assert!(internal.message.starts_with("Internal server error (ref: "));
        assert!(!internal.message.contains("database"));
    }
    async fn body_of(error: ApiError) -> (StatusCode, String) {
        let response = error.into_response();
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
        (status, String::from_utf8(bytes.to_vec()).unwrap())
    }
    #[tokio::test]
    async fn server_errors_hide_internal_text_but_client_errors_keep_theirs() {
        let (status, body) = body_of(ApiError::internal("relation \"users\" does not exist; pg_dump: password=hunter2")).await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert!(body.contains("Internal server error (ref: "), "{body}");
        assert!(!body.contains("relation") && !body.contains("pg_dump") && !body.contains("hunter2"), "{body}");
        let (_, body) = body_of(ApiError::from(crate::core::error::Error::Internal("sqlx: connection refused".into()))).await;
        assert!(!body.contains("sqlx"), "{body}");
        let (_, body) = body_of(ApiError::internal_public("VM deletion failed")).await;
        assert_eq!(body, r#"{"detail":"VM deletion failed"}"#);
        let (status, body) = body_of(ApiError::conflict("Email already exists")).await;
        assert_eq!((status, body.as_str()), (StatusCode::CONFLICT, r#"{"detail":"Email already exists"}"#));
    }
    #[test]
    fn generation_invalidates_tokens_even_in_the_same_second() {
        assert!(session_matches(Some("before"), Some("before"), 42, 42));
        assert!(!session_matches(Some("before"), Some("after"), 42, 42));
        assert!(session_matches(Some("after"), Some("after"), 42, 42));
        assert!(!session_matches(None, Some("after"), 42, 42));
        assert!(!session_matches(None, Some("after"), 41, 42));
        assert!(session_matches(None, Some("after"), 43, 42));
        assert!(session_matches(None, None, 42, 0));
    }
    #[tokio::test]
    async fn setup_missing_fields_matches_source_errors() {
        let state = AppState {
            pool: sqlx::postgres::PgPoolOptions::new()
                .connect_lazy("postgresql://localhost/unused")
                .unwrap(),
            settings: Arc::new({ std::env::set_var("APP_ENV", "test"); Settings::from_env() }),
            database_access: Arc::new(tokio::sync::RwLock::new(())),
        };
        let req = axum::http::Request::builder()
            .header("content-type", "application/json")
            .body(axum::body::Body::from("{}"))
            .unwrap();
        let result =
            ValidatedJson::<crate::schemas::auth::SetupAdminRequest>::from_request(req, &state)
                .await;
        let Err(error) = result else {
            panic!("missing setup fields accepted")
        };
        assert_eq!(error.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            error.detail,
            Some(
                json!([{"type":"missing","loc":["body","email"],"msg":"Field required","input":{}},{"type":"missing","loc":["body","password"],"msg":"Field required","input":{}}])
            )
        );
    }
    #[tokio::test]
    async fn empty_json_body_matches_required_body_error() {
        let state = AppState {
            pool: sqlx::postgres::PgPoolOptions::new()
                .connect_lazy("postgresql://localhost/unused")
                .unwrap(),
            settings: Arc::new({ std::env::set_var("APP_ENV", "test"); Settings::from_env() }),
            database_access: Arc::new(tokio::sync::RwLock::new(())),
        };
        for content_type in [None, Some("application/json")] {
            let mut request = axum::http::Request::builder();
            if let Some(content_type) = content_type {
                request = request.header("content-type", content_type);
            }
            let request = request.body(axum::body::Body::empty()).unwrap();
            let result = ValidatedJson::<serde_json::Value>::from_request(request, &state).await;
            let Err(error) = result else {
                panic!("empty body accepted")
            };
            assert_eq!(error.status, StatusCode::UNPROCESSABLE_ENTITY);
            assert_eq!(error.detail, Some(json!([
                {"type":"missing","loc":["body"],"msg":"Field required","input":null}
            ])));
        }
    }
    #[test]
    fn clear_auth_cookies_emits_exact_set_cookie_headers() {
        std::env::set_var("APP_ENV", "test");
        let mut settings = Settings::from_env();
        settings.session_cookie_name = "im_sess".into();
        settings.csrf_cookie_name = "im_csrf".into();
        for (secure_cookies, suffix) in [(false, ""), (true, "; Secure")] {
            settings.secure_cookies = secure_cookies;
            let mut headers = HeaderMap::new();
            clear_auth_cookies(&mut headers, &settings).unwrap();
            let values: Vec<&str> = headers
                .get_all(header::SET_COOKIE)
                .iter()
                .map(|v| v.to_str().unwrap())
                .collect();
            assert_eq!(
                values,
                vec![
                    format!("im_sess=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax{suffix}"),
                    format!("im_csrf=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax{suffix}"),
                    format!("inventorymgr_refresh=; Path=/api/auth/refresh; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Strict{suffix}"),
                ]
            );
        }
    }
}
pub fn validate_fields(
    value: &mut serde_json::Value,
    fields: &[(&str, bool, FieldKind)],
    nullable: &[&str],
    prefix: &[serde_json::Value],
) -> Vec<serde_json::Value> {
    let mut errors = Vec::new();
    for &(field, required, kind) in fields {
        let mut loc = prefix.to_vec();
        loc.push(json!(field));
        let Some(input) = value.get_mut(field) else {
            if required {
                errors
                    .push(json!({"type":"missing","loc":loc,"msg":"Field required","input":value}));
            }
            continue;
        };
        if input.is_null() && nullable.contains(&field) {
            continue;
        }
        let original = input.clone();
        match kind {
            FieldKind::Bool if !input.is_boolean() => {
                let coerced = match input {
                    serde_json::Value::String(s) => match s.to_lowercase().as_str() {
                        "1" | "true" | "t" | "yes" | "y" | "on" => Some(true),
                        "0" | "false" | "f" | "no" | "n" | "off" => Some(false),
                        _ => None,
                    },
                    serde_json::Value::Number(n) => match n.as_i64() {
                        Some(0) => Some(false),
                        Some(1) => Some(true),
                        _ => None,
                    },
                    _ => None,
                };
                if let Some(b) = coerced {
                    *input = json!(b);
                }
            }
            FieldKind::Int(_, _) if input.as_i64().is_none() => {
                let coerced = input
                    .as_str()
                    .and_then(|s| s.trim().parse::<i64>().ok())
                    .or_else(|| {
                        input
                            .as_f64()
                            .filter(|n| n.fract() == 0.0)
                            .map(|n| n as i64)
                    });
                if let Some(n) = coerced {
                    *input = json!(n);
                }
            }
            _ => {}
        }
        let error = match kind {
            FieldKind::String
            | FieldKind::StrLen(_, _)
            | FieldKind::Email
            | FieldKind::Password
                if !input.is_string() =>
            {
                Some((
                    "string_type",
                    "Input should be a valid string".to_owned(),
                    None,
                ))
            }
            FieldKind::Email if input.as_str().unwrap().len() > 254 => Some((
                "string_too_long",
                "Email must be at most 254 bytes".into(),
                Some(json!({"max_length":254})),
            )),
            FieldKind::Email if crate::schemas::auth::email(input.as_str().unwrap()).is_err() => {
                Some((
                    "value_error",
                    "Value error, must be a valid email address".into(),
                    Some(json!({"error":{}})),
                ))
            }
            FieldKind::Password if input.as_str().unwrap().chars().count() < 8 => Some((
                "string_too_short",
                "String should have at least 8 characters".into(),
                Some(json!({"min_length":8})),
            )),
            FieldKind::Password if input.as_str().unwrap().chars().count() > 1024 => Some((
                "string_too_long",
                "String should have at most 1024 characters".into(),
                Some(json!({"max_length":1024})),
            )),
            FieldKind::StrLen(min, _) if input.as_str().unwrap().chars().count() < min => Some((
                "string_too_short",
                format!(
                    "String should have at least {min} character{}",
                    if min == 1 { "" } else { "s" }
                ),
                Some(json!({"min_length":min})),
            )),
            FieldKind::StrLen(_, max) if input.as_str().unwrap().chars().count() > max => Some((
                "string_too_long",
                format!("String should have at most {max} characters"),
                Some(json!({"max_length":max})),
            )),
            FieldKind::Role
                if !["admin", "editor", "viewer"].contains(&input.as_str().unwrap_or("")) =>
            {
                Some((
                    "enum",
                    "Input should be 'admin', 'editor' or 'viewer'".into(),
                    Some(json!({"expected":"'admin', 'editor' or 'viewer'"})),
                ))
            }
            FieldKind::Accent
                if !ACCENTS.contains(&input.as_str().unwrap_or("")) =>
            {
                Some((
                    "literal_error",
                    "Input should be 'orange', 'blue', 'violet', 'emerald', 'rose' or 'amber'"
                        .into(),
                    Some(
                        json!({"expected":"'orange', 'blue', 'violet', 'emerald', 'rose' or 'amber'"}),
                    ),
                ))
            }
            FieldKind::Bool if input.is_null() || input.is_object() || input.is_array() => {
                Some(("bool_type", "Input should be a valid boolean".into(), None))
            }
            FieldKind::Bool if !input.is_boolean() => Some((
                "bool_parsing",
                "Input should be a valid boolean, unable to interpret input".into(),
                None,
            )),
            FieldKind::Int(_, _) if input.is_null() || input.is_object() || input.is_array() => {
                Some(("int_type", "Input should be a valid integer".into(), None))
            }
            FieldKind::Int(_, _) if input.as_f64().is_some_and(|n| n.fract() != 0.0) => Some((
                "int_from_float",
                "Input should be a valid integer, got a number with a fractional part".into(),
                None,
            )),
            FieldKind::Int(_, _) if input.as_i64().is_none() => Some((
                "int_parsing",
                "Input should be a valid integer, unable to parse string as an integer".into(),
                None,
            )),
            FieldKind::Int(min, _) if input.as_i64().unwrap() < min => Some((
                "greater_than_equal",
                format!("Input should be greater than or equal to {min}"),
                Some(json!({"ge":min})),
            )),
            FieldKind::Int(_, max) if input.as_i64().unwrap() > max => Some((
                "less_than_equal",
                format!("Input should be less than or equal to {max}"),
                Some(json!({"le":max})),
            )),
            FieldKind::Array if !input.is_array() => {
                Some(("list_type", "Input should be a valid list".into(), None))
            }
            _ => None,
        };
        if let Some((kind, msg, ctx)) = error {
            let mut error = json!({"type":kind,"loc":loc,"msg":msg,"input":original});
            if let Some(ctx) = ctx {
                error["ctx"] = ctx;
            }
            errors.push(error);
        }
    }
    errors
}
