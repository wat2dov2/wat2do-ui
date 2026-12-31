//! What the career tier's routes send, and the words its labels are made of.

use std::collections::BTreeMap;

use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::api::events::model::EventSummaryResponse;
use crate::api::json;
use crate::api::routes::positions::{PositionResponse, PositionType};

/// `career_labels.topics`, as `CareerTopic` spells them.
pub const TOPICS: &[&str] = &[
    "tech",
    "consulting",
    "finance",
    "quant",
    "medicine",
    "law",
    "engineering",
    "networking",
    "resume_interview",
    "hackathon",
    "general_career",
];

/// What a list can be narrowed to: a topic, or the admission test it prepares for.
pub const TOPIC_FILTERS: &[&str] = &[
    "tech",
    "consulting",
    "finance",
    "quant",
    "medicine",
    "law",
    "engineering",
    "networking",
    "resume_interview",
    "hackathon",
    "general_career",
    "mcat",
    "lsat",
];

/// `career_labels.open_to`, as `CareerOpenTo` spells it.
pub const OPEN_TO: &[&str] = &[
    "everyone",
    "any_student",
    "own_school",
    "members",
    "unknown",
];

/// Those that let in a student of another school.
pub const OPEN_TO_OTHER_SCHOOLS: &[&str] = &["everyone", "any_student"];

/// What a career event or position is about (`TOPICS`). Finance covers
/// investment banking, never quant.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CareerTopic {
    Tech,
    Consulting,
    Finance,
    Quant,
    Medicine,
    Law,
    Engineering,
    Networking,
    ResumeInterview,
    Hackathon,
    GeneralCareer,
}

/// `TOPIC_FILTERS`, for the OpenAPI schema. Finance has quant in it too,
/// medicine the MCAT and law the LSAT.
#[allow(dead_code)]
#[derive(ToSchema)]
#[schema(rename_all = "snake_case")]
pub enum CareerTopicFilter {
    Tech,
    Consulting,
    Finance,
    Quant,
    Medicine,
    Law,
    Engineering,
    Networking,
    ResumeInterview,
    Hackathon,
    GeneralCareer,
    Mcat,
    Lsat,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum CareerExam {
    Mcat,
    Lsat,
}

/// Whom an event or position lets in (`OPEN_TO`); `unknown` unless its text says so.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CareerOpenTo {
    Everyone,
    AnyStudent,
    OwnSchool,
    Members,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum CareerCompanyRole {
    Hosts,
    Sponsors,
    Attends,
}

/// What somebody can subscribe to: the student membership by the month or by
/// the term, or the company data.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum PremiumPlan {
    Month,
    Term,
    Company,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum PremiumAccess {
    None,
    Member,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct PremiumPrices {
    /// ISO 4217 in lower case, from the country of the visitor's school.
    #[schema(value_type = PremiumCurrency)]
    pub currency: String,
    pub month_cents: i64,
    /// For all of a term's `term_months` at once.
    pub term_cents: i64,
    pub term_months: i64,
    pub company_month_cents: i64,
}

#[allow(dead_code)]
#[derive(ToSchema)]
#[schema(rename_all = "lowercase")]
pub enum PremiumCurrency {
    Cad,
    Usd,
}

/// How many events a list holds, and where. No event is in two of the parts;
/// what they leave of `total` is on other campuses that don't say who may come.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CareerEventCounts {
    pub total: i64,
    /// Of the visitor's own school; 0 without one.
    pub at_school: i64,
    /// Of other schools, online.
    pub online: i64,
    /// On other campuses, where any student may come.
    pub open: i64,
}

/// What the visitor's lists hold, membership or not.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PremiumCounts {
    pub events: CareerEventCounts,
    /// Those of each `CareerTopicFilter`; one with none is left out.
    pub events_by_topic: BTreeMap<String, CareerEventCounts>,
    pub positions: i64,
    /// Positions of each `CareerTopicFilter`, the same way.
    pub positions_by_topic: BTreeMap<String, i64>,
    /// Different companies the events and positions name.
    pub companies: i64,
}

/// The limits of the company data, each key's own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct CareerDataLimits {
    pub page_size: i64,
    pub per_minute: i64,
    pub per_month: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct PremiumResponse {
    /// The student membership.
    pub access: PremiumAccess,
    /// The company data plan.
    pub company_access: PremiumAccess,
    /// Whether payments run on Stripe's test key, so no card is ever charged.
    pub test_mode: bool,
    pub prices: PremiumPrices,
    /// Schools the lists cover.
    pub schools: i64,
    pub counts: PremiumCounts,
    pub data_limits: CareerDataLimits,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CareerSchool {
    pub slug: String,
    pub name: String,
}

/// What the career label pass read in an event or position.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CareerLabels {
    #[schema(value_type = Vec<CareerTopic>)]
    pub topics: Vec<String>,
    /// The admission test it prepares for.
    #[schema(value_type = Option<CareerExam>, required)]
    pub exam: Option<String>,
    pub online: bool,
    #[schema(value_type = CareerOpenTo)]
    pub open_to: String,
    /// Companies its text names as hosting, sponsoring or attending.
    pub companies: Vec<String>,
    #[schema(value_type = Option<CareerCompanyRole>, required)]
    pub company_role: Option<String>,
}

/// An event as the browse feed gives it, with its career labels.
#[derive(Serialize, ToSchema)]
pub struct CareerEvent<'a> {
    #[serde(flatten)]
    pub event: EventSummaryResponse<'a>,
    #[serde(flatten)]
    pub labels: CareerLabels,
}

/// A position as the positions page gives it, with its career labels.
#[derive(Serialize, ToSchema)]
pub struct CareerPosition {
    #[serde(flatten)]
    pub position: PositionResponse,
    /// The deadline its text states, which `deadline_date` often lacks.
    #[schema(value_type = Option<String>, format = Date, required)]
    #[serde(serialize_with = "json::option_date")]
    pub closes_on: Option<NaiveDate>,
    #[serde(flatten)]
    pub labels: CareerLabels,
}

/// One page of career events. Without a membership `locked` is true and only
/// the few free events are in `items`, while `total` still counts them all.
#[derive(Serialize, ToSchema)]
pub struct CareerEventsResponse<'a> {
    pub items: Vec<CareerEvent<'a>>,
    pub total: i64,
    pub page: i64,
    pub total_pages: i64,
    pub locked: bool,
}

/// One page of open career positions, locked as `CareerEventsResponse` is.
#[derive(Serialize, ToSchema)]
pub struct CareerPositionsResponse {
    pub items: Vec<CareerPosition>,
    pub total: i64,
    pub page: i64,
    pub total_pages: i64,
    pub locked: bool,
}

#[allow(dead_code)]
#[derive(ToSchema)]
pub struct PremiumPlanRequest {
    plan: PremiumPlan,
}

#[allow(dead_code)]
#[derive(ToSchema)]
pub struct PremiumCheckoutRequest {
    plan: PremiumPlan,
    /// The code of the link that first brought them; one that is not ours counts as none.
    from: Option<String>,
}

#[allow(dead_code)]
#[derive(ToSchema)]
pub struct PremiumVisitRequest {
    /// The code of the link they came by.
    from: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PremiumMembershipStatus {
    Active,
    /// The last payment did not go through; Stripe tries the card again.
    PastDue,
    /// It has stopped. One cancelled but still paid for is active until `ends_at`.
    Canceled,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct PremiumMembership {
    pub plan: PremiumPlan,
    pub status: PremiumMembershipStatus,
    /// When the card is charged next; null once it is cancelled.
    #[schema(value_type = Option<String>, format = DateTime, required)]
    #[serde(serialize_with = "json::option_datetime")]
    pub renews_at: Option<DateTime<Utc>>,
    /// When a cancelled one stops, or stopped; null until it is cancelled.
    #[schema(value_type = Option<String>, format = DateTime, required)]
    #[serde(serialize_with = "json::option_datetime")]
    pub ends_at: Option<DateTime<Utc>>,
    /// When a past-due one stops opening anything unless the payment goes
    /// through, which can be over already; null for any other.
    #[schema(value_type = Option<String>, format = DateTime, required)]
    #[serde(serialize_with = "json::option_datetime")]
    pub pay_by: Option<DateTime<Utc>>,
    pub price_cents: i64,
    #[schema(value_type = PremiumCurrency)]
    pub currency: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct PremiumCard {
    /// Stripe's name for it, such as `visa`.
    pub brand: String,
    pub last4: String,
    /// `MM/YY`.
    pub exp: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct PremiumInvoice {
    #[schema(value_type = String, format = DateTime)]
    #[serde(serialize_with = "json::datetime")]
    pub date: DateTime<Utc>,
    /// What it is for; null for one made by hand at Stripe.
    #[schema(required)]
    pub plan: Option<PremiumPlan>,
    pub amount_cents: i64,
    /// How much of it was given back.
    pub refunded_cents: i64,
    #[schema(value_type = PremiumCurrency)]
    pub currency: String,
    #[schema(value_type = PremiumInvoiceStatus)]
    pub status: String,
    /// Stripe's page of it, with the receipt.
    #[schema(required)]
    pub url: Option<String>,
}

#[allow(dead_code)]
#[derive(ToSchema)]
#[schema(rename_all = "lowercase")]
pub enum PremiumInvoiceStatus {
    /// Paid, though part of it may have been given back.
    Paid,
    /// Paid and all given back.
    Refunded,
    /// Not paid yet.
    Open,
    Void,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct PremiumBillingResponse {
    /// The student membership, or the last one.
    #[schema(required)]
    pub membership: Option<PremiumMembership>,
    /// The company data plan, or the last one.
    #[schema(required)]
    pub company: Option<PremiumMembership>,
    /// The card the next payment is taken from.
    #[schema(required)]
    pub card: Option<PremiumCard>,
    /// Newest first.
    pub invoices: Vec<PremiumInvoice>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, sqlx::FromRow, ToSchema)]
pub struct PremiumApiKey {
    #[schema(value_type = String, format = Uuid)]
    pub id: Uuid,
    /// The last four characters, all that is kept of the key itself.
    pub last4: String,
    #[schema(value_type = String, format = DateTime)]
    #[serde(serialize_with = "json::datetime")]
    pub created_at: DateTime<Utc>,
    /// Requests this calendar month (UTC).
    pub requests_this_month: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct PremiumApiKeyCreated {
    /// The key itself, sent this once.
    pub key: String,
    #[serde(flatten)]
    pub api_key: PremiumApiKey,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct CareerDataDate {
    #[schema(value_type = String, format = DateTime)]
    #[serde(serialize_with = "json::datetime")]
    pub starts_at: DateTime<Utc>,
    #[schema(value_type = Option<String>, format = DateTime, required)]
    #[serde(serialize_with = "json::option_datetime")]
    pub ends_at: Option<DateTime<Utc>>,
}

/// One career event in the company data: facts, never a post's words or pictures.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct CareerDataEvent {
    pub id: i64,
    pub title: String,
    /// Its dates still on or ahead, soonest first, in UTC.
    pub dates: Vec<CareerDataDate>,
    /// The IANA time zone of its school.
    pub timezone: String,
    #[schema(required)]
    pub place: Option<String>,
    pub school: CareerSchool,
    #[schema(required)]
    pub club: Option<String>,
    #[serde(flatten)]
    pub labels: CareerLabels,
    /// Its page on wat2do.
    pub url: String,
    /// The post or page it was read from.
    #[schema(required)]
    pub source_url: Option<String>,
    #[schema(value_type = String, format = DateTime)]
    #[serde(serialize_with = "json::datetime")]
    pub updated_at: DateTime<Utc>,
}

/// One open career position in the company data.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct CareerDataPosition {
    pub id: i64,
    pub title: String,
    #[schema(value_type = PositionType, inline)]
    pub position_type: String,
    #[schema(required)]
    pub is_paid: Option<bool>,
    /// The last day to apply, at its school.
    #[schema(value_type = Option<String>, format = Date, required)]
    #[serde(serialize_with = "json::option_date")]
    pub deadline_date: Option<NaiveDate>,
    /// The exact time, when it gives one.
    #[schema(value_type = Option<String>, format = DateTime, required)]
    #[serde(serialize_with = "json::option_datetime")]
    pub deadline_at: Option<DateTime<Utc>>,
    /// The deadline its text states, which `deadline_date` often lacks.
    #[schema(value_type = Option<String>, format = Date, required)]
    #[serde(serialize_with = "json::option_date")]
    pub closes_on: Option<NaiveDate>,
    #[schema(required)]
    pub place: Option<String>,
    pub school: CareerSchool,
    pub club: String,
    #[serde(flatten)]
    pub labels: CareerLabels,
    /// The page of its club on wat2do, which lists its open positions.
    pub url: String,
    pub source_url: String,
    #[schema(value_type = String, format = DateTime)]
    #[serde(serialize_with = "json::datetime")]
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CareerDataEventsResponse {
    pub data: Vec<CareerDataEvent>,
    /// Pass it as `cursor` for the next page; null on the last one.
    #[schema(required)]
    pub next_cursor: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CareerDataPositionsResponse {
    pub data: Vec<CareerDataPosition>,
    /// Pass it as `cursor` for the next page; null on the last one.
    #[schema(required)]
    pub next_cursor: Option<String>,
}
