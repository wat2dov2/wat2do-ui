//! Features only their preview accounts meet until a feature's `open` setting
//! opens it: to everybody else, signed in or not, its routes answer as ones
//! that do not exist.

use axum::extract::FromRequestParts;
use axum::http::request::Parts;

use super::AppState;
use super::auth::{OptionalUser, User, find_user, sha256_hex};
use super::errors::ApiError;
use super::messages::INVALID_OR_EXPIRED_TOKEN;
use super::routes::clubs::campus::NOT_SERVED;

/// Who a feature is open to.
pub struct Preview {
    /// Open to everybody.
    pub open: bool,
    /// SHA-256 of each preview account's trimmed, lower-cased email address.
    pub email_hashes: &'static [String],
}

impl Preview {
    /// Whether the feature is open to the account of this email address.
    pub fn open_to(&self, email: &str) -> bool {
        self.open || self.previews(email)
    }

    fn previews(&self, email: &str) -> bool {
        let email = email.trim().to_lowercase();
        // The tests' own preview accounts; nobody has an address there.
        if cfg!(test) && email.ends_with("@preview.test") {
            return true;
        }
        self.email_hashes.contains(&sha256_hex(&email))
    }

    /// Whoever sent the request, if the feature is open to them: an account, or
    /// nobody signed in once it is open to all. Everybody else gets a 404.
    pub async fn visitor(
        &self,
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Option<User>, ApiError> {
        // The page's sign-in runs out every few minutes; the 401 makes it take a new one.
        if state
            .auth
            .expired(&parts.headers)
            .is_some_and(|user| user.email.is_some_and(|email| self.open_to(&email)))
        {
            return Err(ApiError::authentication(INVALID_OR_EXPIRED_TOKEN));
        }
        let OptionalUser(identity) = OptionalUser::from_request_parts(parts, state).await?;
        let user = match identity {
            Some(identity) => find_user(&state.db, &identity.id).await?,
            None => None,
        };
        match user {
            Some(user) if self.open_to(&user.email) => Ok(Some(user)),
            _ if self.open => Ok(None),
            _ => Err(ApiError::not_found(NOT_SERVED)),
        }
    }
}
