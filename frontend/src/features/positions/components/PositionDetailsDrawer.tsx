import { usePositionView } from "@/features/positions/hooks/usePositionStats";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { CalendarDays, Clock, DollarSign, ExternalLink, MapPin, Mail } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { PositionList } from "@/features/positions/components/PositionList";
import { PositionCardImage } from "@/features/positions/components/PositionCardImage";
import { SavePositionButton } from "@/features/positions/components/SavePositionButton";
import { formatPositionDeadline } from "@/features/positions/lib/positionDates";
import { Button } from "@/shared/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/shared/ui/drawer";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/shared/ui/item";
import { ClubBadgeLink } from "@/features/clubs";
import { AddedAt } from "@/shared/ui/added-at";
import { Separator } from "@/shared/ui/separator";
import { DrawerBody, FormGrid, Section, Stack } from "@/shared/layout";
import { sanitizeHref } from "@/shared/utils/url";
import type { Position } from "@/shared/types";

interface PositionDetailsDrawerProps {
  position: Position | null;
  onClose: () => void;
  positions: Position[];
  onSelect: (position: Position) => void;
}

interface PositionDetailItemProps {
  icon: LucideIcon;
  label: string;
  value: string;
}

function PositionDetailItem({
  icon: Icon,
  label,
  value,
}: PositionDetailItemProps) {
  return (
    <Item className="flex-col items-start px-0">
      <ItemMedia variant="icon">
        <Icon />
      </ItemMedia>
      <ItemContent className="w-full">
        <ItemTitle>{label}</ItemTitle>
        <ItemDescription length="full">{value}</ItemDescription>
      </ItemContent>
    </Item>
  );
}

export function PositionDetailsDrawer({
  position,
  onClose,
  positions,
  onSelect,
}: PositionDetailsDrawerProps) {
  usePositionView(position?.id ?? null, position?.school ?? "");
  const { t, i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  const deadline = useMemo(
    () => (position ? formatPositionDeadline(position, i18n.language, getSchoolTimezone(position.school)) : null),
    [i18n.language, position, getSchoolTimezone],
  );
  const morePositions = useMemo(
    () => positions.filter((item) => item.id !== position?.id).slice(0, 4),
    [position?.id, positions],
  );
  const sourceHref = sanitizeHref(position?.source_url ?? "");
  const index = positions.findIndex((item) => item.id === position?.id);
  const previous = index > 0 ? positions[index - 1] : undefined;
  const next = index >= 0 ? positions[index + 1] : undefined;

  return (
    <Drawer
      open={position !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerContent size="detail">
        {position ? (
          <>
            <DrawerHeader className="text-left" navigation={{ previous: previous ? () => onSelect(previous) : undefined, next: next ? () => onSelect(next) : undefined }}>
              <Stack direction="horizontal" justify="end" gap={2} wrap>
                <SavePositionButton positionId={position.id} />
                {sourceHref ? (
                  <Button asChild variant="outline">
                    <a
                      href={sourceHref}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <ExternalLink />
                      {t("positions.source")}
                    </a>
                  </Button>
                ) : null}
              </Stack>
            </DrawerHeader>

            <Separator />

            <DrawerBody key={position.id}>
              <DrawerDescription className="sr-only">
                {t("positions.drawerDescription", {
                  title: position.title,
                  club: position.club_name,
                })}
              </DrawerDescription>

              <FormGrid columns={2}>
                <Stack gap={6}>
                  <PositionCardImage
                    position={position}
                    variant="detail"
                    onClubNavigate={onClose}
                  />
                  <Section variant="divided" title={t("common.postedBy")}>
                    <ClubBadgeLink
                      clubId={position.club_id}
                      clubName={position.club_name}
                      clubLogoUrl={position.club_logo_url}
                      cohosts={position.cohosts}
                      clubType={position.club_type}
                      school={position.school}
                      onNavigate={onClose}
                    />
                  </Section>
                </Stack>

                <Stack gap={6}>
                  <Stack gap={2} align="start">
                    <DrawerTitle className="text-left text-2xl font-bold leading-tight sm:text-3xl">
                      {position.title}
                    </DrawerTitle>
                    <AddedAt value={position.added_at} timeZone={getSchoolTimezone(position.school)} />
                  </Stack>


                  <FormGrid columns={2} collapse={false}>
                    {deadline ? (
                      <PositionDetailItem
                        icon={CalendarDays}
                        label={t("positions.deadlineLabel")}
                        value={deadline}
                      />
                    ) : null}
                    {position.commitment ? (
                      <PositionDetailItem
                        icon={Clock}
                        label={t("positions.commitmentLabel")}
                        value={position.commitment}
                      />
                    ) : null}
                    {position.location ? (
                      <PositionDetailItem
                        icon={MapPin}
                        label={t("positions.locationLabel")}
                        value={position.location}
                      />
                    ) : null}
                    {position.compensation ? (
                      <PositionDetailItem
                        icon={DollarSign}
                        label={t("positions.compensationLabel")}
                        value={position.compensation}
                      />
                    ) : null}
                    {position.contact_email ? (
                      <PositionDetailItem
                        icon={Mail}
                        label={t("positions.contactLabel")}
                        value={position.contact_email}
                      />
                    ) : null}
                  </FormGrid>

                  <Section variant="divided" title={t("positions.aboutPosition")}>
                    <p className="whitespace-pre-line text-sm text-muted-foreground">
                      {position.description}
                    </p>
                  </Section>

                  {position.requirements.length > 0 ? (
                    <Section variant="divided" title={t("positions.requirements")}>
                      <ul className="list-disc space-y-2 pl-5 text-sm text-muted-foreground">
                        {position.requirements.map((requirement) => (
                          <li key={requirement}>{requirement}</li>
                        ))}
                      </ul>
                    </Section>
                  ) : null}
                </Stack>
              </FormGrid>
              {morePositions.length > 0 ? (
                <>
                  <Separator />
                  <Section title={t("positions.morePositions")}>
                    <PositionList
                      positions={morePositions}
                      isLoading={false}
                      onPositionClick={onSelect}
                    />
                  </Section>
                </>
              ) : null}
            </DrawerBody>
          </>
        ) : null}
      </DrawerContent>
    </Drawer>
  );
}
