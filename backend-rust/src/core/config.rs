use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::env;
#[derive(Clone)]
pub struct Settings {
    pub app_env: String,
    pub database_url: String,
    pub jwt_secret: String,
    /// Base64 of the 32-byte AES-256-GCM key for secrets at rest (ENCRYPTION_KEY).
    pub encryption_key: String,
    pub session_cookie_name: String,
    pub csrf_cookie_name: String,
    pub secure_cookies: bool,
    pub cors_origins: Vec<String>,
    pub backup_dir: String,
    pub pg_bin_dir: String,
    pub host: String,
    pub port: u16,
}
impl std::fmt::Debug for Settings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Settings")
            .field("app_env", &self.app_env)
            .field("database_url", &"[REDACTED]")
            .field("jwt_secret", &"[REDACTED]")
            .field("encryption_key", &"[REDACTED]")
            .field("session_cookie_name", &self.session_cookie_name)
            .field("csrf_cookie_name", &self.csrf_cookie_name)
            .field("secure_cookies", &self.secure_cookies)
            .field("cors_origins", &self.cors_origins)
            .field("backup_dir", &self.backup_dir)
            .field("pg_bin_dir", &self.pg_bin_dir)
            .field("host", &self.host)
            .field("port", &self.port)
            .finish()
    }
}

const PLACEHOLDER_JWT_SECRET: &str = "replace-with-32-byte-random-secret";
const MIN_JWT_SECRET_BYTES: usize = 32;

/// Only an explicit APP_ENV=test may run with a weak secret (unit tests).
fn validate_jwt_secret(app_env: &str, secret: &str) -> Result<(), &'static str> {
    if app_env == "test" {
        return Ok(());
    }
    if secret.is_empty() || secret == PLACEHOLDER_JWT_SECRET {
        return Err("JWT_SECRET must be set to a strong random value");
    }
    if secret.len() < MIN_JWT_SECRET_BYTES {
        return Err("JWT_SECRET must be at least 32 bytes");
    }
    Ok(())
}

fn validate_encryption_key(key: &str) -> Result<(), &'static str> {
    match STANDARD.decode(key) {
        Ok(bytes) if bytes.len() == 32 => Ok(()),
        _ => Err("ENCRYPTION_KEY must be 32 random bytes encoded as base64 (generate: openssl rand -base64 32)"),
    }
}

/// Only development and test may run without a key, deriving one from JWT_SECRET (so rotating
/// the JWT secret breaks secrets stored that way).
fn resolve_encryption_key(app_env: &str, key: Option<String>, jwt_secret: &str) -> Result<String, &'static str> {
    match key.map(|k| k.trim().to_owned()).filter(|k| !k.is_empty()) {
        Some(key) => validate_encryption_key(&key).map(|()| key),
        None if matches!(app_env, "development" | "test") => {
            if app_env == "development" {
                tracing::warn!("ENCRYPTION_KEY is not set; deriving the secrets key from JWT_SECRET (development only)");
            }
            Ok(STANDARD.encode(Sha256::digest(jwt_secret.as_bytes())))
        }
        None => Err("ENCRYPTION_KEY must be set (32 random bytes, base64)"),
    }
}

impl Settings {
    pub fn from_env() -> Self {
        dotenvy::from_filename("../.env").ok();
        dotenvy::dotenv().ok();
        Self::from_vars(|key| env::var(key).ok())
    }
    fn from_vars(var: impl Fn(&str) -> Option<String>) -> Self {
        let get = |key: &str, default: &str| var(key).unwrap_or_else(|| default.to_owned());
        let app_env = get("APP_ENV", "production");
        let jwt_secret = get("JWT_SECRET", PLACEHOLDER_JWT_SECRET);
        if let Err(reason) = validate_jwt_secret(&app_env, &jwt_secret) {
            panic!("{reason}");
        }
        let encryption_key = resolve_encryption_key(&app_env, var("ENCRYPTION_KEY"), &jwt_secret)
            .unwrap_or_else(|reason| panic!("{reason}"));
        // Secure cookies are off by default only where plain-http local use is expected.
        let secure_default = !matches!(app_env.as_str(), "development" | "test");
        let secure_cookies = match var("COOKIE_SECURE").map(|v| v.trim().to_ascii_lowercase()) {
            None => secure_default,
            Some(v) if v == "true" => true,
            Some(v) if v == "false" => false,
            Some(_) => panic!("COOKIE_SECURE must be true or false"),
        };
        Self {
            secure_cookies,
            app_env,
            database_url: get(
                "DATABASE_URL",
                "postgresql://inventorymgr@127.0.0.1:54329/inventorymgr",
            )
            .replace("postgresql+psycopg://", "postgresql://"),
            jwt_secret,
            encryption_key,
            session_cookie_name: get("SESSION_COOKIE_NAME", "inventorymgr_session"),
            csrf_cookie_name: get("CSRF_COOKIE_NAME", "inventorymgr_csrf"),
            cors_origins: get(
                "APP_CORS_ORIGINS",
                "http://localhost:3000,http://127.0.0.1:3000",
            )
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect(),
            backup_dir: get("BACKUP_DIR", "./backups"),
            pg_bin_dir: get("PG_BIN_DIR", ""),
            host: get("HOST", "0.0.0.0"),
            port: get("PORT", "8000")
                .parse()
                .unwrap_or_else(|e| panic!("PORT must be a valid port number (0-65535): {e}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn settings(vars: &'static [(&'static str, &'static str)]) -> Settings {
        Settings::from_vars(|key| vars.iter().find(|(k, _)| *k == key).map(|(_, v)| (*v).to_owned()))
    }
    const STRONG: &str = "0123456789abcdef0123456789abcdef";
    #[test]
    fn weak_jwt_secrets_are_rejected_outside_test() {
        for env in ["development", "production", "staging"] {
            for secret in ["", PLACEHOLDER_JWT_SECRET, "too-short", "0123456789abcdef0123456789abcde"] {
                assert!(validate_jwt_secret(env, secret).is_err(), "{env} accepted {secret:?}");
            }
            assert!(validate_jwt_secret(env, STRONG).is_ok());
        }
        assert!(validate_jwt_secret("test", "").is_ok());
    }
    #[test]
    #[should_panic(expected = "JWT_SECRET")]
    fn missing_secret_panics_in_default_env() {
        settings(&[]);
    }
    const KEY: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
    #[test]
    #[should_panic(expected = "ENCRYPTION_KEY")]
    fn production_requires_encryption_key() {
        settings(&[("APP_ENV", "production"), ("JWT_SECRET", STRONG)]);
    }
    #[test]
    #[should_panic(expected = "ENCRYPTION_KEY")]
    fn production_rejects_short_encryption_key() {
        settings(&[("APP_ENV", "production"), ("JWT_SECRET", STRONG), ("ENCRYPTION_KEY", "c2hvcnQ=")]);
    }
    #[test]
    fn encryption_key_resolution() {
        for bad in ["not base64!", "c2hvcnQ=", &KEY[..40]] {
            assert!(resolve_encryption_key("production", Some(bad.into()), STRONG).is_err(), "{bad:?}");
        }
        assert_eq!(resolve_encryption_key("production", Some(KEY.into()), STRONG).as_deref(), Ok(KEY));
        assert!(resolve_encryption_key("staging", None, STRONG).is_err());
        assert!(resolve_encryption_key("production", Some("  ".into()), STRONG).is_err());
        assert!(resolve_encryption_key("development", None, STRONG).is_ok());
        assert!(resolve_encryption_key("development", Some("bad".into()), STRONG).is_err());
    }
    #[test]
    fn cookie_secure_defaults_and_override() {
        assert!(!settings(&[("APP_ENV", "test")]).secure_cookies);
        assert!(!settings(&[("APP_ENV", "development"), ("JWT_SECRET", STRONG)]).secure_cookies);
        assert!(settings(&[("APP_ENV", "production"), ("JWT_SECRET", STRONG), ("ENCRYPTION_KEY", KEY)]).secure_cookies);
        assert!(settings(&[("APP_ENV", "staging"), ("JWT_SECRET", STRONG), ("ENCRYPTION_KEY", KEY)]).secure_cookies);
        assert!(settings(&[("APP_ENV", "test"), ("COOKIE_SECURE", "true")]).secure_cookies);
        assert!(!settings(&[("APP_ENV", "production"), ("JWT_SECRET", STRONG), ("ENCRYPTION_KEY", KEY), ("COOKIE_SECURE", "false")]).secure_cookies);
    }
    #[test]
    #[should_panic(expected = "COOKIE_SECURE")]
    fn invalid_cookie_secure_panics() {
        settings(&[("APP_ENV", "test"), ("COOKIE_SECURE", "maybe")]);
    }
    #[test]
    #[should_panic(expected = "PORT")]
    fn invalid_port_panics() {
        settings(&[("APP_ENV", "test"), ("PORT", "not-a-port")]);
    }
    #[test]
    #[should_panic(expected = "PORT")]
    fn out_of_range_port_panics() {
        settings(&[("APP_ENV", "test"), ("PORT", "70000")]);
    }
    #[test]
    fn debug_redacts_secrets() {
        const DB_URL: &str = "postgresql://user:super_secret_pw@db.example:5432/inventorymgr";
        let s = settings(&[
            ("APP_ENV", "production"),
            ("JWT_SECRET", STRONG),
            ("ENCRYPTION_KEY", KEY),
            ("DATABASE_URL", DB_URL),
        ]);
        let formatted = format!("{s:?}");
        assert!(!formatted.contains(STRONG), "jwt_secret leaked in Debug");
        assert!(!formatted.contains(KEY), "encryption_key leaked in Debug");
        assert!(!formatted.contains("super_secret_pw"), "database password leaked in Debug");
        assert!(!formatted.contains(DB_URL), "database_url leaked in Debug");
        assert!(formatted.contains("[REDACTED]"), "expected [REDACTED] marker in Debug");
    }
    #[test]
    fn unset_app_env_defaults_to_production() {
        let s = settings(&[("JWT_SECRET", STRONG), ("ENCRYPTION_KEY", KEY)]);
        assert_eq!(s.app_env, "production");
        assert!(s.secure_cookies);
    }
}
