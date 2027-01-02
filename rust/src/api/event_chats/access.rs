//! Who the event chats are open to (`api::preview`).

use axum::extract::FromRequestParts;
use axum::http::request::Parts;

use crate::api::AppState;
use crate::api::auth::{NOT_AUTHENTICATED, User};
use crate::api::errors::ApiError;
use crate::api::preview::Preview;
use crate::controlbox::EVENT_CHATS;

/// Whoever the chats are open to; nobody signed in once they are open to all.
/// Everybody else gets a 404.
pub struct Reader(pub Option<User>);

impl FromRequestParts<AppState> for Reader {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let preview = Preview {
            open: state.event_chats_open,
            email_hashes: &EVENT_CHATS.preview_email_hashes,
        };
        preview.visitor(parts, state).await.map(Self)
    }
}

/// A `Reader` with an account.
pub struct Member(pub User);

impl FromRequestParts<AppState> for Member {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        Reader::from_request_parts(parts, state)
            .await?
            .0
            .map(Self)
            .ok_or_else(|| ApiError::authentication(NOT_AUTHENTICATED))
    }
}
