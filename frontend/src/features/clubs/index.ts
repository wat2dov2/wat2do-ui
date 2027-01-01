/**
 * Clubs Feature
 * Main export point for clubs feature
 */

// Components
export { ClubInput } from "./components/ClubInput";
export { AddClubModal } from "./components/AddClubModal";
export { ClubBadgeLink } from "./components/ClubBadgeLink";
export { ClubTile } from "./components/ClubTile";
export { ClaimClubNotice } from "./components/ClaimClubNotice";

// API
export {
  clubDirectoryQueryOptions,
  getMyClubs,
  getClubById,
  createClubAPI,
  updateClubAPI,
  deleteClubAPI,
} from "./api/clubs.api";
export type { ClubSaveOptions } from "./api/clubs.api";
export { normalizeClub } from "./api/clubService";

// Hooks
export { useOpenClubPanel } from "./hooks/useOpenClubPanel";
export { useSavedClubsStore } from "./store/savedClubs.store";
export { useActiveClub, useOwnClub } from "./hooks/useActiveClub";
export { useNonClubHosts, useIsCampusClub, useEventHosts } from "./hooks/useNonClubHosts";

// The club panel's school site
export { CLUB_PANEL_CLUB_PARAM, clubPanelUrlElsewhere, makeActiveClub } from "./lib/clubPanelSite";
