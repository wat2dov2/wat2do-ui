//! The proof of work each message carries (ALTCHA, <https://altcha.org>): the
//! browser asks for a challenge, solves it by itself and sends both back. A
//! visitor clicks nothing, and a script pays for every message it sends.

use altcha::{
    Challenge, CreateChallengeOptions, Payload, VerifySolutionOptions, create_challenge,
    verify_solution,
};
use anyhow::anyhow;
use base64::Engine;
use chrono::Utc;

use crate::api::errors::ApiError;
use crate::api::messages::SITE_MESSAGE_PROOF_REFUSED;
use crate::api::routes::qr::scans::keyed_hash;
use crate::controlbox::SITE_MESSAGES;
use crate::settings::Settings;

/// The one the browser derives keys with natively (`features/contact/lib/proofOfWork.ts`).
const ALGORITHM: &str = "PBKDF2/SHA-256";
/// A payload is about 700 characters.
pub const MAXIMUM_LENGTH: usize = 2000;

/// What signs a challenge, and what signs the key that solves it.
fn secrets(settings: &Settings) -> Result<(String, String), ApiError> {
    let secret = &settings.poster_hash_secret;
    Ok((
        keyed_hash("site-message-challenge:v1", "", secret)?,
        keyed_hash("site-message-key:v1", "", secret)?,
    ))
}

/// A signed challenge that takes as many key derivations as its secret counter.
pub fn challenge(settings: &Settings) -> Result<Challenge, ApiError> {
    let work = &SITE_MESSAGES.proof_of_work;
    signed_challenge(
        settings,
        work.iterations,
        fastrand::u32(work.minimum_counter..=work.maximum_counter),
        Utc::now().timestamp() + work.expires_seconds,
    )
}

fn signed_challenge(
    settings: &Settings,
    iterations: u32,
    counter: u32,
    expires_at: i64,
) -> Result<Challenge, ApiError> {
    let (challenge_secret, key_secret) = secrets(settings)?;
    create_challenge(CreateChallengeOptions {
        algorithm: ALGORITHM.to_owned(),
        cost: iterations,
        counter: Some(counter),
        expires_at: Some(expires_at),
        hmac_signature_secret: Some(challenge_secret),
        hmac_key_signature_secret: Some(key_secret),
        ..Default::default()
    })
    .map_err(|error| anyhow!("could not make a challenge: {error}").into())
}

/// The nonce of the challenge `proof` solves (ALTCHA's payload: base64 of the
/// challenge and its solution as JSON). The caller lets each nonce count once.
pub fn solved_nonce(proof: &str, settings: &Settings) -> Result<String, ApiError> {
    let refused = || ApiError::validation(SITE_MESSAGE_PROOF_REFUSED);
    let payload: Payload = base64::engine::general_purpose::STANDARD
        .decode(proof)
        .ok()
        .and_then(|json| serde_json::from_slice(&json).ok())
        .ok_or_else(refused)?;
    let (challenge_secret, key_secret) = secrets(settings)?;
    let verified = verify_solution(VerifySolutionOptions {
        hmac_key_signature_secret: Some(key_secret),
        ..VerifySolutionOptions::new(&payload.challenge, &payload.solution, challenge_secret)
    })
    .is_ok_and(|result| result.verified);
    if verified {
        Ok(payload.challenge.parameters.nonce)
    } else {
        Err(refused())
    }
}

#[cfg(test)]
pub mod tests {
    use altcha::{SolveChallengeOptions, solve_challenge};
    use serde_json::{Value, json};

    use super::*;
    use crate::settings::test_settings;

    pub const SECRET: (&str, &str) = ("POSTER_HASH_SECRET", "test-secret");

    fn encode(payload: &Value) -> String {
        base64::engine::general_purpose::STANDARD.encode(payload.to_string())
    }

    fn solve(challenge: &Challenge) -> Value {
        let solution = solve_challenge(SolveChallengeOptions::new(challenge))
            .unwrap()
            .unwrap();
        json!({"challenge": challenge, "solution": solution})
    }

    /// A challenge that is solved at once and expires `seconds` from now.
    fn easy_challenge(settings: &Settings, seconds: i64) -> Challenge {
        signed_challenge(settings, 1, 1, Utc::now().timestamp() + seconds).unwrap()
    }

    /// A new proof, as a browser sends it.
    pub fn proof(settings: &Settings) -> String {
        encode(&solve(&easy_challenge(settings, 60)))
    }

    fn is_refused(proof: &str, settings: &Settings) -> bool {
        matches!(
            solved_nonce(proof, settings),
            Err(ApiError::Validation { detail, .. }) if detail == SITE_MESSAGE_PROOF_REFUSED
        )
    }

    #[test]
    fn a_solved_challenge_is_accepted_and_names_its_nonce() {
        let settings = test_settings(&[SECRET]);
        let challenge = challenge(&settings).unwrap();
        let nonce = solved_nonce(&encode(&solve(&challenge)), &settings).unwrap();
        assert_eq!(nonce, challenge.parameters.nonce);
    }

    #[test]
    fn anything_but_our_own_solved_challenge_is_refused() {
        let settings = test_settings(&[SECRET]);
        let solved = solve(&easy_challenge(&settings, 60));

        let mut unsolved = solved.clone();
        unsolved["solution"]["derivedKey"] = json!("00".repeat(32));
        assert!(is_refused(&encode(&unsolved), &settings));

        let mut altered = solved.clone();
        altered["challenge"]["parameters"]["cost"] = json!(2);
        assert!(is_refused(&encode(&altered), &settings));

        let mut later = solved.clone();
        later["challenge"]["parameters"]["expiresAt"] = json!(4_102_444_800_i64);
        assert!(is_refused(&encode(&later), &settings));

        let mut unsigned = solved.clone();
        unsigned["challenge"]["signature"] = Value::Null;
        assert!(is_refused(&encode(&unsigned), &settings));

        let elsewhere = test_settings(&[("POSTER_HASH_SECRET", "another-secret")]);
        assert!(is_refused(&encode(&solved), &elsewhere));
        assert!(is_refused("", &settings));
        assert!(is_refused("not base64!", &settings));
        assert!(is_refused(&encode(&json!({})), &settings));
    }

    #[test]
    fn an_expired_challenge_is_refused() {
        let settings = test_settings(&[SECRET]);
        let expired = easy_challenge(&settings, -1);
        assert!(is_refused(&encode(&solve(&expired)), &settings));
    }

    #[test]
    fn no_secret_is_our_fault_and_not_the_visitors() {
        let error = challenge(&test_settings(&[])).unwrap_err();
        assert!(matches!(error, ApiError::Internal(_)));
    }
}
