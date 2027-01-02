//! User-facing error strings, the same bytes as `backend/core/errors.py`.
//! `backend/tests/test_rust_constants.py` fails when a string here drifts from
//! its Python namesake; add a string here (same name) when a ported route needs it.

pub const USER_NOT_FOUND: &str = "User not found";
pub const INVALID_OR_EXPIRED_TOKEN: &str = "Invalid or expired token";
pub const CREDENTIALS_INVALID: &str = "Could not validate credentials";
pub const ADMIN_ACCESS_REQUIRED: &str = "Admin access required";
pub const CLUB_MEMBER_OR_ADMIN_ACCESS_REQUIRED: &str = "Club manager or admin access required";
pub const NOT_AUTHORIZED: &str = "Not authorized";
pub const RATE_LIMIT_EXCEEDED: &str = "Too many requests \u{2014} please wait before trying again.";
pub const DB_OPERATION_FAILED: &str = "Database operation failed";
pub const INTERNAL_SERVER_ERROR: &str = "Internal server error";

/// `PG_CODE_TO_HTTP`: Postgres error code to (HTTP status, safe message).
pub const PG_CODE_TO_HTTP: [(&str, u16, &str); 4] = [
    ("23505", 409, "Resource already exists"),
    ("23503", 400, "Referenced resource does not exist"),
    ("23502", 400, "Required field is missing"),
    ("42501", 403, "Insufficient permissions"),
];

// The clubs, users, schools and positions routes.
pub const CLUB_NOT_FOUND: &str = "Club not found";
pub const CLUB_ALREADY_EXISTS: &str = "This club is already on Wat2Do";
pub const CANNOT_REMOVE_YOURSELF: &str = "You cannot remove yourself from the club";
pub const MEMBERS_ALWAYS_FOLLOW_CLUB: &str = "Club members always follow their own club";
pub const SAVED_CLUBS_CAP_REACHED: &str = "Maximum saved clubs limit reached";
pub const CANNOT_DELETE_SELF: &str = "Admins cannot delete their own account";
pub const LAST_ADMIN_REQUIRED: &str = "Cannot remove the last remaining admin";
pub const USER_PROFILE_NOT_FOUND: &str = "User profile not found \u{2014} complete signup first";
pub const POSITION_NOT_FOUND: &str = "Position not found";
pub const SAVED_POSITIONS_CAP_REACHED: &str = "Maximum saved positions limit reached";
pub const DISCOVERY_QUERY_SCHOOL_NOT_FOUND: &str = "Query school is not registered";
pub const PROMOTER_PROGRAM_PAUSED: &str = "The promoter program is paused";
pub const PROMOTER_SCHOOL_REQUIRED: &str = "Choose a school before creating a promoter poster";
pub const PROMOTER_TOS_REQUIRED: &str = "You must accept the promoter terms to enroll";
pub const USER_HAS_PAYOUTS: &str = "Users with payout records cannot be deleted";
pub const USER_HAS_PROMOTER_POSTERS: &str = "Users with promoter posters cannot be deleted";
pub const USER_HAS_PAYOUT_REVIEWS: &str = "Users with payout review records cannot be deleted";

// Events (`api/events`, `api/routes/events.rs` and its neighbours).
pub const EVENT_NOT_FOUND: &str = "Event not found";
pub const REPORT_NOT_FOUND: &str = "Report not found";
pub const CALENDAR_FEED_NOT_FOUND: &str = "Calendar feed not found";
pub const CLUB_EVENT_CREATION_REQUIRED: &str =
    "Only approved club owners can create events for their club";
pub const INVALID_STATUS_TRANSITION: &str = "Invalid status transition";
pub const EVENT_ALREADY_PAST: &str = "Event has already ended and cannot be modified";
pub const GOING_EVENTS_CAP_REACHED: &str = "Maximum going events limit reached";
pub const INVALID_EVENT_OCCURRENCE: &str = "One or more occurrences do not belong to this event";
pub const OCCURRENCE_NOT_SELECTABLE: &str = "One or more occurrences can no longer be selected";
pub const CLUB_PENDING_REVIEW: &str =
    "This club is still awaiting review. You can publish events once it is approved.";

// The qr and payouts routes.
pub const POSTER_NOT_FOUND: &str = "Poster not found";
pub const PAYOUT_NOT_FOUND: &str = "Payout not found";
pub const ID_MISMATCH: &str = "ID mismatch";
pub const REQUIRES_LOCATION: &str = "requires_location";
pub const PROMOTER_ENROLLMENT_REQUIRED: &str = "Promoter enrollment is required";
pub const PROMOTER_POSTER_LIMIT_REACHED: &str = "Maximum active promoter poster limit reached";
pub const PROMOTER_POSTERS_CANNOT_BE_DELETED: &str = "Promoter posters cannot be deleted";
pub const PROMOTER_POSTERS_CANNOT_BE_UPDATED: &str = "Promoter posters cannot be updated";
pub const PROMOTER_TEMPLATE_NOT_FOUND: &str = "Approved poster template not found";
pub const PROMOTER_TEMPLATE_UNAVAILABLE: &str =
    "This poster template is not available for new posters";
pub const PROMOTER_TEMPLATE_SCHOOL_MISMATCH: &str =
    "This poster template is not available for your school";
pub const INVALID_SCAN_CONFIRMATION: &str = "Invalid or expired scan confirmation";
pub const PAYOUT_NOTES_REQUIRED: &str = "Notes are required when holding or voiding a payout";
pub const PAYOUT_EXPORT_PENDING_ONLY: &str = "Only pending payouts can be exported";
pub const INVALID_PAYOUT_FILTERS: &str = "Invalid payout filter range";

// The auth, contact and sponsor submission routes.
pub const NO_REFRESH_TOKEN: &str = "No refresh token";
pub const SESSION_REFRESH_FAILED: &str = "Could not refresh session \u{2014} please log in again";
pub const FAILED_TO_SAVE_TOKEN: &str = "Unable to save verification token. Please try again later.";
pub const REGISTRATION_FAILED: &str = "Unable to complete registration. Please try again later.";
pub const SPONSOR_SUBMISSION_NOT_FOUND: &str = "Sponsor submission not found";
pub const SUBMISSION_SCHOOL_REQUIRED: &str = "Submission club school is not registered";

// The admin outreach and competitor pain point routes.
pub const OUTREACH_LEAD_NOT_FOUND: &str = "Outreach lead not found";
pub const COMPETITOR_PAIN_POINT_NOT_FOUND: &str = "Competitor pain point not found";

// The message bubble (`api/routes/site_messages.rs`).
pub const SITE_MESSAGE_PROOF_REFUSED: &str = "That didn't go through. Please send it again.";
pub const SITE_MESSAGE_SCHOOL_NOT_FOUND: &str = "Message school is not registered";
pub const SITE_MESSAGE_NOT_FOUND: &str = "Message not found";

// The career tier (`api/premium` and its routes).
pub const PREMIUM_PAYMENTS_OFF: &str = "Payments aren't available yet";
pub const PREMIUM_PLAN_RUNNING: &str =
    "You already have this plan. You can change or cancel it under Billing.";
pub const PREMIUM_PLAN_NOT_RUNNING: &str = "You don't have this plan right now";
pub const PREMIUM_NO_BILLING: &str = "There's nothing to manage yet. Pick a plan first.";
pub const PREMIUM_COMPANY_PLAN_REQUIRED: &str = "API keys come with the company data plan";
pub const PREMIUM_API_KEYS_TOO_MANY: &str =
    "That's as many API keys as one company can make in a month";
pub const PREMIUM_API_KEY_NOT_FOUND: &str = "API key not found";
pub const USER_HAS_MEMBERSHIP: &str =
    "This user has a membership that still renews. Cancel it before deleting the account.";
pub const DATA_KEY_INVALID: &str =
    "Send a working API key in the Authorization header: Bearer w2d_...";
pub const DATA_PLAN_ENDED: &str =
    "The company data plan of this API key isn't running. Start it again at wat2do.io/data.";
pub const DATA_MINUTE_LIMIT: &str =
    "This API key has made too many requests this minute. Wait for the seconds in Retry-After.";
pub const DATA_MONTH_LIMIT: &str =
    "This API key has used all its requests for this month. It starts again on the 1st (UTC).";

// Club tickets and payouts (`api/tickets` and its routes).
pub const PAID_TICKETS_DISABLED: &str = "Paid tickets aren't available yet";
pub const TICKETS_REQUIRE_CLUB: &str = "Only an event hosted by a club can have tickets";
pub const PAYOUTS_NOT_READY: &str = "Finish setting up payouts before selling tickets";
pub const TICKETS_NOT_AVAILABLE: &str = "This event doesn't have tickets";
pub const TICKETS_PAUSED: &str = "Tickets are paused for this event";
pub const TICKETS_CLOSED: &str = "Tickets for this date are no longer available";
pub const TICKETS_SOLD_OUT: &str = "There aren't enough tickets left for this date";
pub const TICKET_DATE_NOT_FOUND: &str = "That date isn't part of this event";
pub const TICKETS_NOT_FOR_DATE: &str = "This date doesn't have tickets";
pub const TICKET_DATE_HAS_TICKETS: &str = "People have tickets to a date you took tickets off.";
pub const TICKETED_EVENT_CANCELLED: &str = "This event was cancelled";
pub const TICKET_QUANTITY_TOO_HIGH: &str = "That's more tickets than one order allows";
pub const TICKET_PRICE_OUT_OF_RANGE: &str = "Enter a ticket price within the allowed range";
pub const TICKET_CAPACITY_TOO_HIGH: &str = "That capacity is too high";
pub const TICKET_PRICE_LOCKED: &str =
    "A release's price can't change once people have tickets from it";
pub const TICKET_CAPACITY_BELOW_ISSUED: &str =
    "A release can't have fewer tickets than people already took from it for a date";
pub const TICKET_RELEASES_TOO_MANY: &str = "That's more ticket releases than one event can have";
pub const TICKET_RELEASES_SAME_TIME: &str = "Two releases can't go on sale at the same time";
pub const TICKET_RELEASES_MIXED_PRICES: &str =
    "Make every release free, or give every release a price";
pub const TICKET_RELEASE_UNLIMITED_NOT_LAST: &str = "Only the last release can have no limit";
pub const TICKET_RELEASE_NOT_FOUND: &str = "That release isn't part of this event";
pub const TICKET_RELEASE_HAS_TICKETS: &str =
    "People have tickets from a release you removed, so keep it.";
pub const TICKETS_NOT_ON_SALE: &str = "Tickets for this date aren't on sale yet";
pub const TICKETS_OWN_EVENT: &str = "You run this event, so you can't get tickets to it";
pub const TICKETS_ALREADY_TAKEN: &str = "People already have tickets for this event.";
pub const TICKET_REFUNDS_NEED_CANCELLATION: &str = "Cancel the event first to refund every ticket";
pub const EVENT_HAS_PAID_TICKETS: &str =
    "This event has sold tickets. Cancel it instead, and every buyer is refunded.";
pub const TICKETED_EVENT_CLUB_LOCKED: &str =
    "An event with tickets stays with the club running them";
pub const TICKETED_DATE_IN_USE: &str =
    "A date with sold tickets can't be removed. Refund those tickets first.";
pub const TICKET_NOT_FOUND: &str = "Ticket not found";
pub const TICKET_ORDER_NOT_FOUND: &str = "Order not found";
pub const TICKET_ALREADY_REFUNDED: &str = "This ticket was already refunded";
pub const TICKET_ALREADY_USED: &str = "This ticket was already used at the door";
pub const TICKET_REFUND_ALREADY_DECLINED: &str =
    "The club already declined a refund for this ticket";
pub const TICKET_REFUND_NOT_REQUESTED: &str = "Nobody asked for a refund on this ticket";
pub const FREE_TICKET_NOT_REFUNDABLE: &str = "A free ticket has nothing to refund";
pub const PAID_TICKET_NOT_RETURNABLE: &str =
    "A paid ticket can't be given back. Ask the club for a refund instead.";
pub const USER_HAS_TICKET_ORDERS: &str = "Users who bought tickets cannot be deleted";
pub const CLUB_SELLS_TICKETS: &str = "Clubs that sell tickets cannot be deleted";
pub const PAYMENT_PROVIDER_UNAVAILABLE: &str =
    "Payments are unavailable right now. Please try again in a minute.";
pub const STRIPE_SIGNATURE_INVALID: &str = "Invalid Stripe signature";

// The submissions, uploads and AI routes.
pub const SUBMISSION_NOT_FOUND: &str = "Submission not found";
pub const POSITION_ALREADY_EXISTS: &str = "This position already exists";
pub const POSITION_IMAGE_NO_POSITION: &str = "No open position was found in this image";
pub const EVENT_IMAGE_NO_EVENT: &str =
    "No event could be read from this image. Try a clearer poster or enter the details manually.";

// The instagram publishing routes.
pub const INSTAGRAM_PUBLISH_BATCH_NOT_FOUND: &str = "Instagram publishing batch not found";
pub const INSTAGRAM_PUBLISH_BATCH_VERSION_CONFLICT: &str = "Instagram publishing batch was changed";
pub const INSTAGRAM_PUBLISH_BATCH_NOT_EDITABLE: &str = "Instagram publishing batch is not editable";
pub const INSTAGRAM_PUBLISHING_NOT_CONFIGURED: &str = "Instagram publishing is not configured";
pub const INSTAGRAM_REAUTHORIZATION_REQUIRED: &str = "Instagram account requires reauthorization";
pub const INSTAGRAM_SONG_EXISTS: &str = "This song is already on the list";
pub const INSTAGRAM_SONG_NOT_FOUND: &str = "Song not found";
pub const FOLLOW_CANDIDATE_SCHOOL_NOT_FOUND: &str = "Follow candidate school is not registered";
