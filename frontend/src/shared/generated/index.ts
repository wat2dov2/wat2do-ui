/**
 * Convenience re-exports from the auto-generated OpenAPI types.
 *
 * Regenerate with:  npm run generate-types
 *
 * Import these instead of hand-writing backend response shapes.
 */

import type { components } from "./api-types";

// ── Auth ────────────────────────────────────────────────────────────
export type ApiTokenResponse = components["schemas"]["TokenResponse"];

// ── Users ───────────────────────────────────────────────────────────
export type ApiUserResponse = components["schemas"]["UserResponse"];
export type ApiMeResponse = components["schemas"]["MeResponse"];

// ── Events ──────────────────────────────────────────────────────────
export type ApiEventCreate = components["schemas"]["EventCreate"];
export type ApiEventResponse = components["schemas"]["EventResponse"];
export type ApiEventPublicResponse = components["schemas"]["EventPublicResponse"];
export type ApiEventSummaryResponse = components["schemas"]["EventSummaryResponse"];
export type ApiEventFeedResponse = components["schemas"]["EventFeedResponse"];
export type ApiEventStatsResponse = components["schemas"]["EventStatsResponse"];
export type ApiEventAttendeesResponse = components["schemas"]["EventAttendeesResponse"];
export type ApiLatestAddedItem = components["schemas"]["LatestAddedItem"];
export type ApiGoingEventSelection = components["schemas"]["GoingEventSelection"];
export type ApiGoingEventSelectionUpdate =
  components["schemas"]["GoingEventSelectionUpdate"];
export type ApiGoingEventStatusResponse =
  components["schemas"]["GoingEventStatusResponse"];

// ── Positions ───────────────────────────────────────────────────────
export type ApiPositionStatsResponse = components["schemas"]["PositionStatsResponse"];
export type ApiPositionResponse = components["schemas"]["PositionResponse"];
export type ApiPaginatedPositionResponse =
  components["schemas"]["PositionDirectoryResponse"];
export type ApiPositionCreate = components["schemas"]["PositionCreate"];
export type ApiPositionSubmissionResponse = components["schemas"]["PositionSubmissionResponse"];
export type ApiPositionSubmissionPage = components["schemas"]["PaginatedResponse_PositionSubmissionResponse_"];
export type ApiPositionImageResponse = components["schemas"]["PositionImageResponse"];

// ── Instagram Publishing ───────────────────────────────────────────
export type ApiInstagramPositionPostResponse =
  components["schemas"]["InstagramPositionPostResponse"];
export type ApiInstagramPublishBatchResponse =
  components["schemas"]["InstagramPublishBatchResponse"];
export type ApiInstagramPublishBatchSummaryResponse =
  components["schemas"]["InstagramPublishBatchSummaryResponse"];
export type ApiPaginatedInstagramPublishBatchSummaryResponse =
  components["schemas"]["PaginatedResponse_InstagramPublishBatchSummaryResponse_"];
export type ApiInstagramPublishBatchUpdate =
  components["schemas"]["InstagramPublishBatchUpdate"];
export type ApiInstagramPublishBatchPublish =
  components["schemas"]["InstagramPublishBatchPublish"];
export type ApiInstagramSongCreate =
  components["schemas"]["InstagramSongCreate"];
export type ApiInstagramSongResponse =
  components["schemas"]["InstagramSongResponse"];
export type ApiInstagramAccountStatsResponse =
  components["schemas"]["InstagramAccountStatsResponse"];
export type ApiInstagramAccountPostResponse =
  components["schemas"]["InstagramAccountPostResponse"];
export type ApiFollowCandidateResponse =
  components["schemas"]["FollowCandidateResponse"];
export type ApiPaginatedFollowCandidateResponse =
  components["schemas"]["PaginatedResponse_FollowCandidateResponse_"];
export type ApiFollowCandidateDecision =
  components["schemas"]["FollowCandidateDecision"];
export type ApiFollowCandidateDecisionsResponse =
  components["schemas"]["FollowCandidateDecisionsResponse"];
export type ApiAutomatedFollowResponse =
  components["schemas"]["AutomatedFollowResponse"];
export type ApiPaginatedAutomatedFollowResponse =
  components["schemas"]["PaginatedResponse_AutomatedFollowResponse_"];
export type ApiFollowPostResponse = components["schemas"]["FollowPostResponse"];
export type ApiFollowedAccountEventResponse =
  components["schemas"]["FollowedAccountEventResponse"];
export type ApiPaginatedFollowedAccountEventResponse =
  components["schemas"]["PaginatedResponse_FollowedAccountEventResponse_"];

// ── Event Submissions ───────────────────────────────────────────────
export type ApiSubmissionResponse = components["schemas"]["SubmissionResponse"];

// ── Clubs ───────────────────────────────────────────────────
export type ApiClubResponse = components["schemas"]["ClubResponse"];
export type ApiClubExistsResponse = components["schemas"]["ClubExistsResponse"];
export type ApiAdminClubResponse = components["schemas"]["AdminClubResponse"];
export type ApiClubClaimLinkResponse = components["schemas"]["ClubClaimLinkResponse"];
export type ApiPaginatedClubsResponse = components["schemas"]["PaginatedResponse_ClubResponse_"];
export type ApiCampusClubs = components["schemas"]["CampusClubs"];
export type ApiCampusEventsResponse = components["schemas"]["CampusEventsResponse"];
export type ApiPaginatedAdminClubsResponse =
  components["schemas"]["PaginatedResponse_AdminClubResponse_"];

// ── Reports ─────────────────────────────────────────────────────────
export type ApiReportResponse = components["schemas"]["ReportResponse"];

// ── QR Codes ────────────────────────────────────────────────────────
export type ApiQrCodeCreate = components["schemas"]["QrCodeCreate"];
export type ApiQrCodeResponse = components["schemas"]["QrCodeResponse"];
export type ApiQrCodeRedirect = components["schemas"]["QrCodeRedirect"];
export type ApiQrCodeScanResponse = components["schemas"]["QrCodeScanResponse"];
export type ApiPromoterPosterBatchCreate =
  components["schemas"]["PromoterPosterBatchCreate"];
export type ApiPromoterPosterBatchResponse =
  components["schemas"]["PromoterPosterBatchResponse"];
export type ApiPromoterEarningsResponse =
  components["schemas"]["PromoterEarningsResponse"];
export type ApiCampusCoverageResponse =
  components["schemas"]["CampusCoverageResponse"];

// ── Poster Payouts ──────────────────────────────────────────────────
export type ApiUserPosterPayoutResponse =
  components["schemas"]["UserPosterPayoutResponse"];
export type ApiPosterPayoutResponse =
  components["schemas"]["PosterPayoutResponse"];
export type ApiAdminPayoutDetail =
  components["schemas"]["AdminPayoutDetail"];
export type ApiPayoutCsvExportResponse =
  components["schemas"]["PayoutCsvExportResponse"];
export type ApiPayoutStatusUpdate =
  components["schemas"]["PayoutStatusUpdate"];
export type ApiPaginatedPosterPayoutResponse =
  components["schemas"]["PaginatedResponse_PosterPayoutResponse_"];

// ── Tickets ─────────────────────────────────────────────────────────
export type ApiEventTicketingResponse = components["schemas"]["EventTicketingResponse"];
export type ApiEventTicketingUpdate = components["schemas"]["EventTicketingUpdate"];
export type ApiEventTicketDeskResponse = components["schemas"]["EventTicketDeskResponse"];
export type ApiTicketResponse = components["schemas"]["TicketResponse"];
export type ApiTicketOrderResponse = components["schemas"]["TicketOrderResponse"];
export type ApiTicketAttendee = components["schemas"]["TicketAttendee"];
export type ApiTicketCheckInResponse = components["schemas"]["TicketCheckInResponse"];
export type ApiTicketCheckoutResponse = components["schemas"]["TicketCheckoutResponse"];
export type ApiTicketRefundsResponse = components["schemas"]["TicketRefundsResponse"];
export type ApiClubPayoutStatus = components["schemas"]["ClubPayoutStatus"];
export type ApiStripeRedirectResponse = components["schemas"]["StripeRedirectResponse"];

// ── The user's own submissions ──────────────────────────────────────
export type ApiMySubmissionsResponse = components["schemas"]["MySubmissionsResponse"];
export type ApiSubmissionStatus = components["schemas"]["SubmissionStatus"];

// ── Notification inbox ──────────────────────────────────────────────
export type ApiNotificationInboxResponse = components["schemas"]["NotificationInboxResponse"];
export type ApiNotificationResponse = components["schemas"]["NotificationResponse"];
export type ApiNotificationKind = components["schemas"]["NotificationKind"];

// ── The career tier ────────────────────────────────────────────────
export type ApiPremiumResponse = components["schemas"]["PremiumResponse"];
export type ApiPremiumPlan = components["schemas"]["PremiumPlan"];
export type ApiPremiumBillingResponse = components["schemas"]["PremiumBillingResponse"];
export type ApiPremiumMembership = components["schemas"]["PremiumMembership"];
export type ApiPremiumApiKey = components["schemas"]["PremiumApiKey"];
export type ApiPremiumApiKeyCreated = components["schemas"]["PremiumApiKeyCreated"];
export type ApiCareerTopic = components["schemas"]["CareerTopic"];
export type ApiCareerEventsResponse = components["schemas"]["CareerEventsResponse"];
export type ApiCareerPositionsResponse = components["schemas"]["CareerPositionsResponse"];
export type ApiCareerDataEvent = components["schemas"]["CareerDataEvent"];

// ── Event chats ─────────────────────────────────────────────────────
export type ApiEventChatResponse = components["schemas"]["EventChatResponse"];
export type ApiEventChatEvent = components["schemas"]["EventChatEvent"];
export type ApiEventChatMessage = components["schemas"]["EventChatMessage"];
export type ApiEventChatMessagesResponse = components["schemas"]["EventChatMessagesResponse"];
export type ApiEventChatPerson = components["schemas"]["EventChatPerson"];
export type ApiEventChatReply = components["schemas"]["EventChatReply"];
export type ApiEventChatReportReason = components["schemas"]["EventChatReportCreate"]["reason"];
export type ApiEventChatRoom = components["schemas"]["EventChatRoom"];
export type ApiEventChatRoomUpdate = components["schemas"]["EventChatRoomUpdate"];
export type ApiEventChatSentResponse = components["schemas"]["EventChatSentResponse"];
export type ApiEventChatViewer = components["schemas"]["EventChatViewer"];
