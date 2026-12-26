import { LogIn, Star } from "lucide-react";
import { Section, Stack } from "@/shared/layout";
import { Badge } from "@/shared/ui/badge";
import { AvatarStack } from "@/shared/ui/avatar-stack";
import { ClubBadgeLink } from "@/features/clubs";
import { ClubCategoryBadge } from "@/shared/components/ClubCategoryBadge";
import { CLUB_CATEGORY_STYLE_SLUGS } from "@/shared/data/clubCategoryStyles";
import { ShowcaseBlock } from "./ShowcaseBlock";

const BADGE_VARIANTS = [
  "default",
  "secondary",
  "destructive",
  "success",
  "warning",
  "muted",
  "outline",
  "live",
  "soon",
  "new",
  "going",
  "featured",
  "starts",
] as const;

export function BadgesSection() {
  return (
    <Section
      id="badges"
      title="Badges"
      description="Compact status and category indicators."
      variant="surface"
    >
      <Stack gap={6}>
        <ShowcaseBlock label="Avatar stack with fallback and overflow">
          <AvatarStack
            avatars={[{ name: "Alex", src: "" }, { name: "Sam", src: "" }, { name: "Taylor", src: "" }]}
            overflowCount={3}
            overflowLabel="3 more people"
          />
        </ShowcaseBlock>
        <ShowcaseBlock label="Shared club badge with a fixed cohost count">
          <ClubBadgeLink disabled clubName="University Campus Community Club" cohosts={[{ id: 2, club_name: "Second Club", logo_url: null }]} />
        </ShowcaseBlock>
        <ShowcaseBlock label="Club badge of a verified event (its club claimed its page)">
          <ClubBadgeLink disabled verified clubName="UW Blueprint" />
        </ShowcaseBlock>
        <ShowcaseBlock label="Variants">
          <Stack direction="horizontal" gap={2} align="center" className="flex-wrap">
            {BADGE_VARIANTS.map((variant) => (
              <Badge key={variant} variant={variant}>
                {variant}
              </Badge>
            ))}
          </Stack>
        </ShowcaseBlock>

        <ShowcaseBlock label="Sizes">
          <Stack direction="horizontal" gap={2} align="center">
            <Badge size="sm">Small</Badge>
            <Badge size="md">Medium</Badge>
            <Badge size="lg">Large</Badge>
            <Badge size="stacked">Stacked</Badge>
            <Badge variant="featured" size="icon" role="img" aria-label="Featured">
              <Star aria-hidden className="fill-current stroke-none" />
            </Badge>
          </Stack>
        </ShowcaseBlock>

        <ShowcaseBlock label="With icon (sized and spaced by the badge)">
          <Badge variant="muted">
            <LogIn aria-hidden />
            Sign-in required
          </Badge>
        </ShowcaseBlock>


        <ShowcaseBlock label="Club categories (fixed registry: colour + icon + label per slug)">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {[...CLUB_CATEGORY_STYLE_SLUGS, "not-a-category"].map((slug) => (
              <ClubCategoryBadge key={slug} type={slug} />
            ))}
          </div>
        </ShowcaseBlock>
      </Stack>
    </Section>
  );
}
