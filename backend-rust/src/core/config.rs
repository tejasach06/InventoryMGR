use std::env;
#[derive(Clone, Debug)]
pub struct Settings {
    pub app_env: String,
    pub database_url: String,
    pub jwt_secret: String,
    pub session_cookie_name: String,
    pub csrf_cookie_name: String,
    pub secure_cookies: bool,
    pub cors_origins: Vec<String>,
    pub backup_dir: String,
    pub pg_bin_dir: String,
    pub host: String,
    pub port: u16,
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

impl Settings {
    pub fn from_env() -> Self {
        dotenvy::from_filename("../.env").ok();
        dotenvy::dotenv().ok();
        Self::from_vars(|key| env::var(key).ok())
    }
    fn from_vars(var: impl Fn(&str) -> Option<String>) -> Self {
        let get = |key: &str, default: &str| var(key).unwrap_or_else(|| default.to_owned());
        let app_env = get("APP_ENV", "development");
        let jwt_secret = get("JWT_SECRET", PLACEHOLDER_JWT_SECRET);
        if let Err(reason) = validate_jwt_secret(&app_env, &jwt_secret) {
            panic!("{reason}");
        }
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
    #[test]
    fn cookie_secure_defaults_and_override() {
        assert!(!settings(&[("APP_ENV", "test")]).secure_cookies);
        assert!(!settings(&[("APP_ENV", "development"), ("JWT_SECRET", STRONG)]).secure_cookies);
        assert!(settings(&[("APP_ENV", "production"), ("JWT_SECRET", STRONG)]).secure_cookies);
        assert!(settings(&[("APP_ENV", "staging"), ("JWT_SECRET", STRONG)]).secure_cookies);
        assert!(settings(&[("APP_ENV", "test"), ("COOKIE_SECURE", "true")]).secure_cookies);
        assert!(!settings(&[("APP_ENV", "production"), ("JWT_SECRET", STRONG), ("COOKIE_SECURE", "false")]).secure_cookies);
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
}
