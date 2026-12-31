//! Who the career tier is open to. Until `premium.json` opens it, that is only
//! the preview accounts, and to everybody else, signed in or not, its routes
//! answer as ones that do not exist.

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::{HeaderMap, header};
use url::Url;

use crate::api::AppState;
use crate::api::auth::{NOT_AUTHENTICATED, OptionalUser, User, find_user, sha256_hex};
use crate::api::errors::ApiError;
use crate::api::messages::INVALID_OR_EXPIRED_TOKEN;
use crate::api::routes::clubs::campus::NOT_SERVED;
use crate::controlbox::PREMIUM;
use crate::schools;

/// Whether the tier is open to the account of this email address.
pub fn open_to(state: &AppState, email: &str) -> bool {
    state.premium_open || in_preview(email)
}

fn in_preview(email: &str) -> bool {
    let email = email.trim().to_lowercase();
    // The tests' own preview accounts; nobody has an address there.
    if cfg!(test) && email.ends_with("@preview.test") {
        return true;
    }
    PREMIUM.preview_email_hashes.contains(&sha256_hex(&email))
}

/// Whoever the tier is open to; nobody signed in once it is open to all.
/// Everybody else gets a 404.
pub struct Visitor(pub Option<User>);

impl FromRequestParts<AppState> for Visitor {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        // The page's sign-in runs out every few minutes; the 401 makes it take a new one.
        if state
            .auth
            .expired(&parts.headers)
            .is_some_and(|user| user.email.is_some_and(|email| open_to(state, &email)))
        {
            return Err(ApiError::authentication(INVALID_OR_EXPIRED_TOKEN));
        }
        let OptionalUser(identity) = OptionalUser::from_request_parts(parts, state).await?;
        let user = match identity {
            Some(identity) => find_user(&state.db, &identity.id).await?,
            None => None,
        };
        match user {
            Some(user) if open_to(state, &user.email) => Ok(Self(Some(user))),
            _ if state.premium_open => Ok(Self(None)),
            _ => Err(ApiError::not_found(NOT_SERVED)),
        }
    }
}

/// A `Visitor` with an account.
pub struct Customer(pub User);

impl FromRequestParts<AppState> for Customer {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        Visitor::from_request_parts(parts, state)
            .await?
            .0
            .map(Self)
            .ok_or_else(|| ApiError::authentication(NOT_AUTHENTICATED))
    }
}

/// The site a request's page is on, to come back to from Stripe: ours without a
/// school, or the school's whose own address the browser names. Any other
/// address is not ours, and the person's own school's site stands in for it.
pub async fn site(state: &AppState, headers: &HeaderMap, user: &User) -> Result<String, ApiError> {
    let configured = &state.settings.frontend_url;
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|origin| origin.to_str().ok())
        .unwrap_or_default();
    let site = schools::frontend_url(configured, None)?;
    if site == origin {
        return Ok(site);
    }
    let subdomain = Url::parse(origin)
        .ok()
        .and_then(|url| url.host_str()?.split('.').next().map(str::to_owned))
        .unwrap_or_default();
    if let Some(school) = schools::by_slug(&state.db, &subdomain).await? {
        let site = schools::frontend_url(configured, Some(&school.slug))?;
        if site == origin {
            return Ok(site);
        }
    }
    Ok(schools::frontend_url(configured, user.school.as_deref())?)
}
