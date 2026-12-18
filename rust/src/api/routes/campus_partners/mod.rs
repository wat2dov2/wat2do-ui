//! `/campus-partners`: a school's campus partners (Tony, 2026-12-17, after Ramp's
//! accounting-firm partners), the office that touches every club there (the
//! student union's clubs office, residence life or orientation leaders).
//!
//! Each partner has a co-branded page on its school's site (`/partners/<slug>`)
//! to share with every club: its claim links carry the partner's slug, and a
//! claim sent from them records the partner (`clubs::claims`), so the clubs a
//! partner onboarded are the clubs with an approved claim from its page. Each
//! also has a monthly report behind its own link (`report`). Admins create
//! partners and read how many clubs each onboarded.

pub mod report;

#[cfg(test)]
mod database_tests;

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::Row;
use sqlx::postgres::PgRow;
use unicode_normalization::UnicodeNormalization;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::api::AppState;
use crate::api::auth::AdminUser;
use crate::api::body::{Body, Extra, Str};
use crate::api::cache_control;
use crate::api::errors::ApiError;
use crate::api::json;
use crate::api::routes::clubs::SCHOOL_NOT_REGISTERED;
use crate::api::routes::qr::school_id_by_slug;
use crate::api::validation::{Length, PathParams, Validator};
use crate::constants::MAX_SCHOOL_LENGTH;
use crate::controlbox::API_CACHE;
use crate::db::read_with_retry;

/// Who a partner is: the offices that reach every club at a school.
pub const KINDS: &[&str] = &["clubs_office", "residence_life", "orientation"];
const MIN_NAME_LENGTH: usize = 2;
const MAX_NAME_LENGTH: usize = 80;
const MAX_SLUG_LENGTH: usize = 60;
pub const CAMPUS_PARTNER_NOT_FOUND: &str = "Campus partner not found";
pub const PARTNER_CLUB_ALREADY_RUN: &str =
    "This club already has a team, so ask its team to add you";
const SLUG_TAKEN: &str = "This school already has a campus partner with that name";
const NAME_NEEDS_LETTERS: &str = "The name needs at least one letter or number";

#[derive(ToSchema)]
#[serde(rename_all = "snake_case")]
#[allow(dead_code)]
enum CampusPartnerKind {
    ClubsOffice,
    ResidenceLife,
    Orientation,
}

/// A partner as its co-branded page shows it.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct CampusPartnerResponse {
    /// The page's address on its school's site: `/partners/<slug>`.
    pub slug: String,
    pub name: String,
    #[schema(value_type = CampusPartnerKind, inline)]
    pub kind: String,
    /// The school's slug, whose site serves the page.
    pub school: String,
}

/// A partner as admins read it: its report link and the clubs it onboarded.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct AdminCampusPartnerResponse {
    #[schema(value_type = String, format = Uuid)]
    pub id: Uuid,
    #[serde(flatten)]
    pub partner: CampusPartnerResponse,
    /// Opens the partner's monthly report: `/partner-reports/<report_token>`.
    #[schema(value_type = String, format = Uuid)]
    pub report_token: Uuid,
    /// Clubs with an approved claim sent from the partner's page.
    pub clubs_onboarded: i64,
    /// Claims sent from the partner's page still waiting for review.
    pub claims_pending: i64,
    #[schema(value_type = String, format = DateTime)]
    #[serde(serialize_with = "json::datetime")]
    pub created_at: DateTime<Utc>,
}

/// A partner's columns, `p` being the partner and `s` its school.
const PARTNER_COLUMNS: &str = "p.slug, p.name, p.kind, s.slug::text AS school";
/// The admin read's columns: the partner's, its report token and its claims.
const ADMIN_COLUMNS: &str = "p.id, p.slug, p.name, p.kind, s.slug::text AS school, \
     p.report_token, p.created_at, \
     (SELECT count(DISTINCT cc.club_id) FROM public.club_claims cc \
      WHERE cc.partner_id = p.id AND cc.status = 'approved') AS clubs_onboarded, \
     (SELECT count(*) FROM public.club_claims cc \
      WHERE cc.partner_id = p.id AND cc.status = 'pending') AS claims_pending";

impl CampusPartnerResponse {
    fn from_row(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            slug: row.try_get("slug")?,
            name: row.try_get("name")?,
            kind: row.try_get("kind")?,
            school: row.try_get("school")?,
        })
    }
}

impl AdminCampusPartnerResponse {
    fn from_row(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            partner: CampusPartnerResponse::from_row(row)?,
            report_token: row.try_get("report_token")?,
            clubs_onboarded: row.try_get("clubs_onboarded")?,
            claims_pending: row.try_get("claims_pending")?,
            created_at: row.try_get("created_at")?,
        })
    }
}

/// The address a partner's name gives its page: lower-case letters and digits,
/// accents dropped, every other run of characters one hyphen.
pub fn slug_for(name: &str) -> String {
    let mut slug = String::new();
    for character in name.nfd().flat_map(char::to_lowercase) {
        if character.is_ascii_alphanumeric() {
            slug.push(character);
        } else if !unicode_normalization::char::is_combining_mark(character)
            && !slug.is_empty()
            && !slug.ends_with('-')
        {
            slug.push('-');
        }
    }
    slug.truncate(MAX_SLUG_LENGTH);
    slug.trim_end_matches('-').to_owned()
}

#[utoipa::path(
    get,
    path = "/campus-partners/",
    tag = "campus-partners",
    operation_id = "list_campus_partners_campus_partners__get",
    summary = "List Campus Partners",
    description = "Admin: every campus partner, the most clubs onboarded first.",
    responses(
        (status = 200, description = "Successful Response", body = Vec<AdminCampusPartnerResponse>),
    )
)]
pub async fn list_campus_partners(
    State(state): State<AppState>,
    AdminUser(_): AdminUser,
) -> Result<Json<Vec<AdminCampusPartnerResponse>>, ApiError> {
    let sql = format!(
        "SELECT {ADMIN_COLUMNS} FROM public.campus_partners p \
         JOIN public.schools s ON s.id = p.school_id \
         ORDER BY clubs_onboarded DESC, p.created_at DESC, p.id"
    );
    let rows = read_with_retry(|| sqlx::query(&sql).fetch_all(&state.db)).await?;
    let partners = rows
        .iter()
        .map(AdminCampusPartnerResponse::from_row)
        .collect::<Result<_, _>>()?;
    Ok(Json(partners))
}

#[allow(dead_code)]
#[derive(ToSchema)]
pub struct CampusPartnerCreate {
    /// The school's slug.
    #[schema(max_length = 255)]
    school: String,
    #[schema(min_length = 2, max_length = 80)]
    name: String,
    #[schema(value_type = CampusPartnerKind, inline)]
    kind: String,
}

/// A validated `CampusPartnerCreate`.
#[derive(Debug, PartialEq)]
struct NewPartner {
    school: String,
    name: String,
    kind: String,
    slug: String,
}

fn read_new_partner(mut body: Body) -> Result<NewPartner, ApiError> {
    let school = body.required_string("school", &Str::new().strip().max(MAX_SCHOOL_LENGTH));
    let name = body.required_string(
        "name",
        &Str::new().strip().min(MIN_NAME_LENGTH).max(MAX_NAME_LENGTH),
    );
    let kind = body.required_string("kind", &Str::new().one_of(KINDS));
    body.finish()?;
    let (Some(school), Some(name), Some(kind)) = (school, name, kind) else {
        return Err(ApiError::Internal(anyhow::anyhow!(
            "a finished body kept every required field"
        )));
    };
    let slug = slug_for(&name);
    if slug.is_empty() {
        return Err(ApiError::validation(NAME_NEEDS_LETTERS));
    }
    Ok(NewPartner {
        school: school.to_lowercase(),
        name,
        kind,
        slug,
    })
}

#[utoipa::path(
    post,
    path = "/campus-partners/",
    tag = "campus-partners",
    operation_id = "create_campus_partner_campus_partners__post",
    summary = "Create Campus Partner",
    description = "Admin: add a school's campus partner; its page's address comes from its name.",
    request_body = CampusPartnerCreate,
    responses(
        (status = 201, description = "Successful Response", body = AdminCampusPartnerResponse),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn create_campus_partner(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let partner = read_new_partner(Body::parse(&bytes, &headers, Extra::Forbid)?)?;
    let school_id = school_id_by_slug(&state.db, &partner.school)
        .await?
        .ok_or_else(|| ApiError::validation(SCHOOL_NOT_REGISTERED))?;
    // A name whose address the school already has is refused, never renamed.
    let id = sqlx::query_scalar::<_, Uuid>(
        "INSERT INTO public.campus_partners (school_id, slug, name, kind, created_by) \
         VALUES ($1, $2, $3, $4, $5) \
         ON CONFLICT ON CONSTRAINT campus_partners_school_slug_key DO NOTHING RETURNING id",
    )
    .bind(school_id)
    .bind(&partner.slug)
    .bind(&partner.name)
    .bind(&partner.kind)
    .bind(admin.id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| ApiError::conflict(SLUG_TAKEN))?;
    let sql = format!(
        "SELECT {ADMIN_COLUMNS} FROM public.campus_partners p \
         JOIN public.schools s ON s.id = p.school_id WHERE p.id = $1"
    );
    let row = sqlx::query(&sql).bind(id).fetch_one(&state.db).await?;
    Ok((
        StatusCode::CREATED,
        Json(AdminCampusPartnerResponse::from_row(&row)?),
    )
        .into_response())
}

/// The partner whose page `slug` names on `school`'s site.
pub async fn partner_by_slug(
    db: &sqlx::PgPool,
    school: &str,
    slug: &str,
) -> Result<Option<(Uuid, CampusPartnerResponse)>, ApiError> {
    let sql = format!(
        "SELECT p.id, {PARTNER_COLUMNS} FROM public.campus_partners p \
         JOIN public.schools s ON s.id = p.school_id WHERE s.slug = $1 AND p.slug = $2"
    );
    let row =
        read_with_retry(|| sqlx::query(&sql).bind(school).bind(slug).fetch_optional(db)).await?;
    Ok(match row {
        Some(row) => Some((row.try_get("id")?, CampusPartnerResponse::from_row(&row)?)),
        None => None,
    })
}

#[utoipa::path(
    get,
    path = "/campus-partners/{school}/{slug}",
    tag = "campus-partners",
    operation_id = "get_campus_partner_campus_partners__school___slug__get",
    summary = "Get Campus Partner",
    description = "Public: the partner whose co-branded page is `/partners/<slug>` on the school's site.",
    params(
        ("school" = String, Path, max_length = 255),
        ("slug" = String, Path, max_length = 60),
    ),
    responses(
        (status = 200, description = "Successful Response", body = CampusPartnerResponse),
        (status = 422, description = "Validation Error", body = crate::api::routes::HttpValidationError),
    )
)]
pub async fn get_campus_partner(
    State(state): State<AppState>,
    path: PathParams,
) -> Result<Response, ApiError> {
    let mut check = Validator::default();
    let school = check
        .path(&path, "school")
        .string(Length::default().max(MAX_SCHOOL_LENGTH));
    let slug = check
        .path(&path, "slug")
        .string(Length::default().max(MAX_SLUG_LENGTH));
    check.finish()?;
    let (_, partner) = partner_by_slug(&state.db, &school, &slug)
        .await?
        .ok_or_else(|| ApiError::not_found(CAMPUS_PARTNER_NOT_FOUND))?;
    Ok(cache_control::shared(
        Json(partner),
        &API_CACHE.public_catalog,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn a_partners_name_gives_its_page_address() {
        assert_eq!(slug_for("WUSA Clubs"), "wusa-clubs");
        assert_eq!(
            slug_for("  Residence Life & Housing!  "),
            "residence-life-housing"
        );
        assert_eq!(slug_for("Vie en résidence"), "vie-en-residence");
        assert_eq!(slug_for("O-Week 2027"), "o-week-2027");
        assert_eq!(slug_for("!!!"), "");
        let long = slug_for(&"club office ".repeat(10));
        assert!(long.len() <= MAX_SLUG_LENGTH && !long.ends_with('-'));
    }

    fn new_partner(value: Value) -> Result<NewPartner, ApiError> {
        read_new_partner(Body::from_value(value, Extra::Forbid))
    }

    #[test]
    fn a_new_partner_needs_a_school_a_name_and_a_known_kind() {
        let partner = new_partner(json!({
            "school": " UWaterloo ", "name": " WUSA Clubs ", "kind": "clubs_office"
        }))
        .unwrap();
        assert_eq!(
            partner,
            NewPartner {
                school: "uwaterloo".into(),
                name: "WUSA Clubs".into(),
                kind: "clubs_office".into(),
                slug: "wusa-clubs".into(),
            }
        );
        for body in [
            json!({"school": "uwaterloo", "name": "W", "kind": "clubs_office"}),
            json!({"school": "uwaterloo", "name": "WUSA Clubs", "kind": "sponsor"}),
            json!({"name": "WUSA Clubs", "kind": "orientation"}),
            json!({"school": "uwaterloo", "name": "WUSA Clubs", "kind": "orientation", "slug": "x"}),
        ] {
            assert!(
                matches!(new_partner(body.clone()), Err(ApiError::RequestValidation(ref issues)) if issues.len() == 1),
                "{body}"
            );
        }
        assert!(matches!(
            new_partner(json!({"school": "uwaterloo", "name": "!!!", "kind": "orientation"})),
            Err(ApiError::Validation { .. })
        ));
    }

    #[test]
    fn an_admin_partner_carries_the_page_fields_then_its_numbers() {
        let partner = AdminCampusPartnerResponse {
            id: Uuid::nil(),
            partner: CampusPartnerResponse {
                slug: "wusa-clubs".into(),
                name: "WUSA Clubs".into(),
                kind: "clubs_office".into(),
                school: "uwaterloo".into(),
            },
            report_token: Uuid::nil(),
            clubs_onboarded: 12,
            claims_pending: 2,
            created_at: DateTime::parse_from_rfc3339("2026-12-01T05:00:00Z")
                .unwrap()
                .with_timezone(&Utc),
        };
        let value = serde_json::to_value(partner).unwrap();
        let keys: Vec<&String> = value.as_object().unwrap().keys().collect();
        assert_eq!(
            keys,
            [
                "id",
                "slug",
                "name",
                "kind",
                "school",
                "report_token",
                "clubs_onboarded",
                "claims_pending",
                "created_at"
            ]
        );
        assert_eq!(value["created_at"], "2026-12-01T05:00:00Z");
    }
}
