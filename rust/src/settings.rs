//! Environment settings, read from the process environment after loading
//! `backend/.env` (the working directory of every wat2do service).
//! Names, defaults and parsing match `backend/core/config.py` (pydantic-settings).

use std::sync::LazyLock;

use anyhow::{Context, Result};
use regex::Regex;
use uuid::Uuid;

pub struct Settings {
    /// "development", "testing" or "production".
    pub environment: String,
    pub database_url: String,
    /// Base64 PKCS#8 DER of the EC P-256 key that signs our access tokens.
    pub auth_signing_key: String,
    /// Google sign-in's client secret (the client id is in `controlbox/authentication.json`).
    pub google_oauth_client_secret: String,
    pub ingest_agent_database_url: String,
    pub aws_region: String,
    /// The S3 API (Cloudflare R2 in production) holding uploaded and ingested
    /// media, with its own keys; SES keeps the AWS credentials.
    pub storage_endpoint_url: String,
    pub storage_access_key_id: String,
    pub storage_secret_access_key: String,
    pub storage_bucket_name: String,
    pub storage_public_base_url: String,
    /// `OPENAI_API_KEY`: the image extraction routes' vision model; empty disables them.
    pub openai_api_key: String,
    /// `OPENAI_EXTRACTION_MODEL`, the model those routes ask.
    pub openai_extraction_model: String,
    /// `ANTHROPIC_API_KEY`: the Claude API key that answers the message bubble;
    /// empty leaves every message to a person. Only Rust reads it.
    pub anthropic_api_key: String,
    /// `DISCORD_BOT_TOKEN`: our Discord bot, which reads the clubs' announcements in our own
    /// server (`ingestion::discord`). Only Rust reads it.
    pub discord_bot_token: String,
    pub event_feed_revalidation_url: String,
    pub event_feed_revalidation_secret: String,
    pub event_feed_revalidation_timeout_seconds: f64,
    /// False sends nothing: each email is logged and counted as delivered.
    pub email_delivery_enabled: bool,
    pub email_from: String,
    pub email_unsubscribe_secret: String,
    /// Decrypts the stored Instagram publishing tokens (a Fernet key).
    pub instagram_token_encryption_key: String,
    /// The website route that draws carousel slides as JPEGs, the bearer
    /// secret it expects, and how long a slide may take.
    pub instagram_slide_render_url: String,
    pub instagram_slide_render_secret: String,
    pub instagram_slide_render_timeout_seconds: f64,
    /// Exact origins the API answers cross-origin requests from.
    pub cors_origins: Vec<String>,
    /// Trusted dynamic origins (school subdomains), matched in full.
    pub cors_origin_regex: Option<Regex>,
    pub cookie_domain: String,
    pub cookie_secure: bool,
    pub refresh_cookie_path: String,
    pub poster_visitor_cookie_path: String,
    /// Keys the HMACs of client IPs (`hash_client_ip`) and QR visitor tokens.
    pub poster_hash_secret: String,
    /// `POSTER_CONFIRMATION_SECRET`: signs promoter scan confirmation tokens.
    pub poster_confirmation_secret: String,
    pub frontend_url: String,
    /// The platform's Stripe secret key, and its Connect webhook's signing
    /// secret for paid club tickets (`api/tickets`). Only Rust reads them.
    pub stripe_secret_key: String,
    pub stripe_webhook_secret: String,
    /// The signing secret of the platform's own webhook, for the career tier's
    /// subscriptions (`api/premium`).
    pub stripe_premium_webhook_secret: String,
    /// Where Stripe answers; a test names its stand-in here.
    pub stripe_api_url: String,
    /// Bearer keys of `/webhooks/automate` and `/webhooks/event-change-alerts`
    /// (the Mac's `io.wat2do.event-change-alerts` timer). Empty refuses every call.
    pub automate_webhook_key: String,
    pub event_change_alerts_key: String,
    /// `TRUSTED_PROXIES`: peers whose client-IP headers `client_ip` believes.
    pub trusted_proxies: Vec<String>,
    /// uvicorn's `FORWARDED_ALLOW_IPS`: peers whose `X-Forwarded-For` and
    /// `X-Forwarded-Proto` rewrite the request's client and scheme.
    pub forwarded_allow_ips: Vec<String>,
    /// `CAMPUS_EVENTS_USER_IDS`: the only accounts that see which hosts are
    /// not student clubs (`clubs.organizer_kind`) while campus events are
    /// tried out, as a JSON list of `users.id`. It names people, so it lives
    /// with the other settings rather than in the repository. Only Rust reads
    /// it.
    pub campus_events_user_ids: Vec<Uuid>,
}

/// The defaults `core/config.py` uses when a variable is unset.
const DEFAULT_CORS_ORIGINS: &[&str] = &["http://localhost:3000"];
const DEFAULT_TRUSTED_PROXIES: &[&str] = &["127.0.0.1", "::1"];
/// uvicorn's own default for `FORWARDED_ALLOW_IPS`.
const DEFAULT_FORWARDED_ALLOW_IPS: &str = "127.0.0.1,::1";

impl Settings {
    fn load() -> Result<Self> {
        // A missing .env is fine: production-like runs pass real variables.
        let _ = dotenvy::dotenv();
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    /// Build settings from `lookup` (the environment, or a map in tests).
    pub fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Result<Self> {
        let optional = |name: &str| lookup(name).unwrap_or_default().trim().to_owned();
        let required = |name: &str| {
            let value = optional(name);
            anyhow::ensure!(!value.is_empty(), "{name} is not set");
            Ok(value)
        };
        let or_default = |name: &str, default: &str| {
            Some(optional(name))
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| default.to_owned())
        };
        let list = |name: &str, default: &[&str]| -> Result<Vec<String>> {
            let raw = optional(name);
            if raw.is_empty() {
                return Ok(default.iter().map(|value| (*value).to_owned()).collect());
            }
            // pydantic-settings reads list fields as JSON.
            serde_json::from_str(&raw).with_context(|| format!("{name} must be a JSON list"))
        };
        // A JSON list of `users.id`, none when unset.
        let user_ids = |name: &str| -> Result<Vec<Uuid>> {
            list(name, &[])?
                .iter()
                .map(|id| Uuid::parse_str(id.trim()))
                .collect::<Result<_, _>>()
                .with_context(|| format!("{name} must list user ids"))
        };
        let cors_origin_regex = Some(optional("CORS_ORIGIN_REGEX"))
            .filter(|pattern| !pattern.is_empty())
            .map(|pattern| {
                // Python matches with `re.fullmatch`.
                Regex::new(&format!("^(?:{pattern})$")).context("CORS_ORIGIN_REGEX is invalid")
            })
            .transpose()?;
        Ok(Self {
            environment: or_default("ENVIRONMENT", "development"),
            database_url: required("DATABASE_URL")?,
            auth_signing_key: optional("AUTH_SIGNING_KEY"),
            // Untrimmed, like Python: Google compares it byte for byte.
            google_oauth_client_secret: lookup("GOOGLE_OAUTH_CLIENT_SECRET").unwrap_or_default(),
            ingest_agent_database_url: optional("INGEST_AGENT_DATABASE_URL"),
            aws_region: or_default("AWS_REGION", "ca-central-1"),
            storage_endpoint_url: optional("STORAGE_ENDPOINT_URL"),
            storage_access_key_id: optional("STORAGE_ACCESS_KEY_ID"),
            storage_secret_access_key: optional("STORAGE_SECRET_ACCESS_KEY"),
            storage_bucket_name: optional("STORAGE_BUCKET_NAME"),
            storage_public_base_url: optional("STORAGE_PUBLIC_BASE_URL")
                .trim_end_matches('/')
                .to_owned(),
            openai_api_key: optional("OPENAI_API_KEY"),
            openai_extraction_model: or_default("OPENAI_EXTRACTION_MODEL", "gpt-6-luna"),
            anthropic_api_key: optional("ANTHROPIC_API_KEY"),
            discord_bot_token: optional("DISCORD_BOT_TOKEN"),
            event_feed_revalidation_url: optional("EVENT_FEED_REVALIDATION_URL"),
            event_feed_revalidation_secret: optional("EVENT_FEED_REVALIDATION_SECRET"),
            event_feed_revalidation_timeout_seconds: optional("EVENT_FEED_REVALIDATION_TIMEOUT")
                .parse()
                .unwrap_or(3.0),
            email_delivery_enabled: parse_bool(
                "EMAIL_DELIVERY_ENABLED",
                &optional("EMAIL_DELIVERY_ENABLED"),
                false,
            )?,
            email_from: or_default("EMAIL_FROM", "wat2do <notifications@wat2do.io>"),
            // Untrimmed, like Python: the signing key must match the API's byte for byte.
            email_unsubscribe_secret: lookup("EMAIL_UNSUBSCRIBE_SECRET").unwrap_or_default(),
            instagram_token_encryption_key: optional("INSTAGRAM_TOKEN_ENCRYPTION_KEY"),
            instagram_slide_render_url: optional("INSTAGRAM_SLIDE_RENDER_URL"),
            instagram_slide_render_secret: optional("INSTAGRAM_SLIDE_RENDER_SECRET"),
            instagram_slide_render_timeout_seconds: optional("INSTAGRAM_SLIDE_RENDER_TIMEOUT")
                .parse()
                .unwrap_or(30.0),
            cors_origins: list("CORS_ORIGINS", DEFAULT_CORS_ORIGINS)?,
            cors_origin_regex,
            cookie_domain: optional("COOKIE_DOMAIN"),
            cookie_secure: parse_bool("COOKIE_SECURE", &optional("COOKIE_SECURE"), true)?,
            refresh_cookie_path: or_default("REFRESH_COOKIE_PATH", "/auth/refresh"),
            poster_visitor_cookie_path: or_default("POSTER_VISITOR_COOKIE_PATH", "/qr"),
            // Untrimmed, like Python: an HMAC key must match the stored hashes byte for byte.
            poster_hash_secret: lookup("POSTER_HASH_SECRET").unwrap_or_default(),
            poster_confirmation_secret: lookup("POSTER_CONFIRMATION_SECRET").unwrap_or_default(),
            frontend_url: or_default("FRONTEND_URL", "http://localhost:3000"),
            stripe_secret_key: optional("STRIPE_SECRET_KEY"),
            stripe_webhook_secret: optional("STRIPE_WEBHOOK_SECRET"),
            stripe_premium_webhook_secret: optional("STRIPE_PREMIUM_WEBHOOK_SECRET"),
            stripe_api_url: or_default("STRIPE_API_URL", "https://api.stripe.com/v1"),
            // Untrimmed, like Python: compared byte for byte with the caller's token.
            automate_webhook_key: lookup("AUTOMATE_WEBHOOK_KEY").unwrap_or_default(),
            event_change_alerts_key: lookup("EVENT_CHANGE_ALERTS_KEY").unwrap_or_default(),
            trusted_proxies: list("TRUSTED_PROXIES", DEFAULT_TRUSTED_PROXIES)?,
            forwarded_allow_ips: or_default("FORWARDED_ALLOW_IPS", DEFAULT_FORWARDED_ALLOW_IPS)
                .split(',')
                .map(|host| host.trim().to_owned())
                .collect(),
            campus_events_user_ids: user_ids("CAMPUS_EVENTS_USER_IDS")?,
        })
    }

    pub fn is_production(&self) -> bool {
        self.environment.eq_ignore_ascii_case("production")
    }

    /// `Settings.is_allowed_origin`: an exact configured origin or a full
    /// match of `CORS_ORIGIN_REGEX`.
    pub fn is_allowed_origin(&self, origin: Option<&str>) -> bool {
        let Some(origin) = origin.filter(|origin| !origin.is_empty()) else {
            return false;
        };
        self.cors_origins.iter().any(|allowed| allowed == origin)
            || self
                .cors_origin_regex
                .as_ref()
                .is_some_and(|regex| regex.is_match(origin))
    }
}

/// pydantic's lax boolean parsing of a string.
fn parse_bool(name: &str, raw: &str, default: bool) -> Result<bool> {
    match raw.to_ascii_lowercase().as_str() {
        "" => Ok(default),
        "1" | "on" | "t" | "true" | "y" | "yes" => Ok(true),
        "0" | "off" | "f" | "false" | "n" | "no" => Ok(false),
        _ => anyhow::bail!("{name} must be a boolean"),
    }
}

static SETTINGS: LazyLock<Result<Settings, String>> =
    LazyLock::new(|| Settings::load().map_err(|error| format!("{error:#}")));

/// The loaded settings; the first call reads `.env`.
pub fn settings() -> Result<&'static Settings> {
    SETTINGS
        .as_ref()
        .map_err(|error| anyhow::anyhow!("{error}"))
        .context("invalid settings")
}

#[cfg(test)]
pub(crate) fn test_settings(overrides: &[(&str, &str)]) -> Settings {
    let mut values: std::collections::HashMap<String, String> = [
        ("DATABASE_URL", "postgres://localhost/wat2do".to_owned()),
        (
            "AUTH_SIGNING_KEY",
            crate::api::auth::test_tokens::signing_key(),
        ),
    ]
    .into_iter()
    .map(|(name, value)| (name.to_owned(), value))
    .collect();
    for (name, value) in overrides {
        values.insert((*name).to_owned(), (*value).to_owned());
    }
    Settings::from_lookup(|name| values.get(name).cloned()).expect("valid test settings")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn revalidation_url_and_secret_are_stripped_like_python() {
        // event_feed_revalidation.py strips both before use.
        let settings = test_settings(&[
            (
                "EVENT_FEED_REVALIDATION_URL",
                "  https://wat2do.io/api/revalidate \n",
            ),
            ("EVENT_FEED_REVALIDATION_SECRET", "\tsecret  "),
        ]);
        assert_eq!(
            settings.event_feed_revalidation_url,
            "https://wat2do.io/api/revalidate"
        );
        assert_eq!(settings.event_feed_revalidation_secret, "secret");
        let blank = test_settings(&[("EVENT_FEED_REVALIDATION_URL", "   ")]);
        assert!(blank.event_feed_revalidation_url.is_empty());
    }

    #[test]
    fn defaults_match_core_config() {
        let settings = test_settings(&[]);
        assert_eq!(settings.environment, "development");
        assert!(!settings.is_production());
        assert_eq!(settings.cors_origins, ["http://localhost:3000"]);
        assert!(settings.cors_origin_regex.is_none());
        assert!(settings.cookie_secure);
        assert_eq!(settings.refresh_cookie_path, "/auth/refresh");
        assert_eq!(settings.poster_visitor_cookie_path, "/qr");
        assert_eq!(settings.trusted_proxies, ["127.0.0.1", "::1"]);
        assert_eq!(settings.forwarded_allow_ips, ["127.0.0.1", "::1"]);
    }

    #[test]
    fn is_production_ignores_case() {
        assert!(test_settings(&[("ENVIRONMENT", "Production")]).is_production());
        assert!(test_settings(&[("ENVIRONMENT", "production")]).is_production());
        assert!(!test_settings(&[("ENVIRONMENT", "testing")]).is_production());
    }

    #[test]
    fn lists_are_json_and_booleans_are_lax() {
        let settings = test_settings(&[
            (
                "CORS_ORIGINS",
                r#"["https://wat2do.io","https://www.wat2do.io"]"#,
            ),
            ("COOKIE_SECURE", "False"),
            ("TRUSTED_PROXIES", r#"["10.0.0.0/8"]"#),
        ]);
        assert_eq!(
            settings.cors_origins,
            ["https://wat2do.io", "https://www.wat2do.io"]
        );
        assert!(!settings.cookie_secure);
        assert_eq!(settings.trusted_proxies, ["10.0.0.0/8"]);
        let lookup = |name: &str| match name {
            "CORS_ORIGINS" => Some("https://wat2do.io".to_owned()),
            _ => Some("x".to_owned()),
        };
        assert!(Settings::from_lookup(lookup).is_err());
    }

    #[test]
    fn allowed_origins_match_exactly_or_by_full_regex() {
        let settings = test_settings(&[
            ("CORS_ORIGINS", r#"["https://wat2do.io"]"#),
            ("CORS_ORIGIN_REGEX", "^https://[a-z0-9-]+[.]wat2do.io$"),
        ]);
        assert!(settings.is_allowed_origin(Some("https://wat2do.io")));
        assert!(settings.is_allowed_origin(Some("https://uwaterloo.wat2do.io")));
        assert!(!settings.is_allowed_origin(Some("https://uwaterloo.wat2do.io.evil.com")));
        assert!(!settings.is_allowed_origin(Some("https://wat2do.io/")));
        assert!(!settings.is_allowed_origin(Some("")));
        assert!(!settings.is_allowed_origin(None));
        let unanchored = test_settings(&[("CORS_ORIGIN_REGEX", "https://a[.]io")]);
        assert!(!unanchored.is_allowed_origin(Some("https://a.io.evil")));
        assert!(unanchored.is_allowed_origin(Some("https://a.io")));
    }

    #[test]
    fn preview_accounts_are_a_json_list_of_user_ids() {
        assert!(test_settings(&[]).campus_events_user_ids.is_empty());
        let id = "6f1c8a1e-0d7b-4c55-9a43-2b8e8f0c1d2e";
        let settings = test_settings(&[("CAMPUS_EVENTS_USER_IDS", &format!(r#"[" {id} "]"#))]);
        assert_eq!(
            settings.campus_events_user_ids,
            [Uuid::parse_str(id).unwrap()]
        );
        let lookup = |variable: &str| match variable {
            "DATABASE_URL" => Some("postgres://localhost/wat2do".to_owned()),
            "CAMPUS_EVENTS_USER_IDS" => Some(r#"["not-an-id"]"#.to_owned()),
            _ => None,
        };
        assert!(Settings::from_lookup(lookup).is_err());
    }
}
