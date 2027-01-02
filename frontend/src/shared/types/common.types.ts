import type { ApiClubResponse } from "@/shared/generated";

/** Admin review state. Only approved clubs are listed publicly. */
export type ClubStatus = ApiClubResponse["status"];

export interface Club {
  id: number;
  club_name: string;
  status: ClubStatus;
  categories: string[];
  club_page: string;
  ig: string | null;
  discord: string | null;
  club_type: string;
  logo_url?: string | null;
  created_at?: string | null;
  school: string;
  event_count?: number;
  position_count?: number;
  /** Someone runs the club on Wat2Do (it has an owner or a team), so it shows the verified check. */
  verified?: boolean;
  /** Which of `club_page`, `ig` and `discord` no longer lead anywhere. */
  gone_links?: string[];
}
