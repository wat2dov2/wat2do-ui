import { ClubTile } from "@/features/clubs";
import { ProfileListSection, type ProfileListEmpty } from "@/features/profile/components/ProfileListSection";
import type { Club } from "@/shared/types";
import { ItemRow, type ItemRowTarget } from "@/shared/ui/item";

interface ProfileClubSectionProps {
  title: string;
  clubs: Club[];
  isPending: boolean;
  empty: ProfileListEmpty;
  /** What a club's row opens. */
  target: (club: Club) => ItemRowTarget;
}

/** One of the profile's club lists: each club's logo and name. */
export function ProfileClubSection({ title, clubs, isPending, empty, target }: ProfileClubSectionProps) {
  return (
    <ProfileListSection
      title={title}
      rows={clubs}
      isPending={isPending}
      empty={empty}
      rowKey={(club) => club.id}
      renderRow={(club) => (
        <ItemRow
          media={<ClubTile club={club} />}
          title={club.club_name}
          target={target(club)}
        />
      )}
    />
  );
}
