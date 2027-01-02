"use client";

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Bookmark, Briefcase, CalendarCheck, Check, ImageUp } from "lucide-react";
import { useRequestSchool } from "@/app/client-providers";
import { MonthPreviewCalendar } from "@/features/contact/components/MonthPreviewCalendar";
import { PREVIEW_COUNTS, type EventPreview, type FeaturePreviews, type PositionPreview } from "@/features/contact/lib/featurePreviews";
import { CampusScene } from "@/features/events/components/CampusPicture";
import { hasCampusWorld } from "@/features/events/lib/campusWorlds";
import { positionDeadlineLabel } from "@/features/positions/lib/positionDates";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { FormGrid, Stack } from "@/shared/layout";
import { cn } from "@/shared/lib/utils";
import { AvatarStack } from "@/shared/ui/avatar-stack";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { EventCardContent } from "@/shared/ui/event-card-content";
import { Inert } from "@/shared/ui/inert";
import { Item, ItemContent, ItemDescription, ItemMedia, ItemRow, ItemTitle } from "@/shared/ui/item";
import { SchoolIcon } from "@/shared/ui/school-icon";
import { Skeleton, SkeletonLine } from "@/shared/ui/skeleton";
import { IconTile, ImageTile } from "@/shared/ui/tile";
import { formatCardDate, formatStartsIn } from "@/shared/utils/date";

/** The crests that stand for every school: six of Canada's over six of the United States'. */
const CREST_SCHOOLS = [
  "uwaterloo", "utsg", "mcgill", "ubc", "queensu", "mcmaster",
  "columbia", "umich", "berkeley", "cornell", "nyu", "houston",
] as const;

/** How long before an event its reminder comes, in minutes. */
const REMINDER_MINUTES = 60;

/** A count from nothing up, for a list's placeholders. */
const places = (count: number) => Array.from({ length: count }, (_, index) => index);

interface FeatureCardsProps {
  /** Null while they load, and when the school's events cannot be read: the cards then keep only their words. */
  previews?: FeaturePreviews | null;
  isLoading?: boolean;
}

/** One thing to do on Wat2Do: its name, a line about it, and a picture of it that only the eye needs. */
function FeatureCard({ title, text, className, children }: { title: string; text?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <Card className={cn("gap-4 overflow-hidden py-5", className)}>
      <CardHeader className="gap-1 px-5">
        <CardTitle className="text-lg leading-snug"><h3>{title}</h3></CardTitle>
        {text ? <CardDescription className="text-[15px]">{text}</CardDescription> : null}
      </CardHeader>
      {children}
    </Card>
  );
}

/** A card's picture at its foot, level with the one beside it. */
function CardPicture({ children }: { children: ReactNode }) {
  return <Inert className="mt-auto px-5">{children}</Inert>;
}

/** A small window of the app, in front of the map. */
function Panel({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div data-elevation="control" className={cn("relative rounded-xl border border-border bg-surface p-2.5 dark:bg-surface-elevated", className)}>
      {children}
    </div>
  );
}

/** An event as the list shows it, as tall with one line of title as with two. */
function ListedEvent({ event }: { event: EventPreview | null }) {
  const { i18n } = useTranslation();
  const now = usePageClock();
  const { getSchoolTimezone } = useSchoolDirectory();
  const school = useRequestSchool();
  return (
    <div className="flex h-22 items-start gap-3">
      {event ? (
        <>
          <ImageTile size="poster" src={event.image?.src ?? null} kind={event.image?.kind ?? "poster"} fallback={null} />
          <EventCardContent
            title={event.title}
            date={formatCardDate(event, getSchoolTimezone(school), i18n.language, new Date(now()))}
            location={event.location}
            interactive={false}
            className="min-w-0 py-0 sm:py-0"
          />
        </>
      ) : (
        <>
          <Skeleton className="h-18 w-14.5 shrink-0" />
          <div className="min-w-0 flex-1 space-y-1.5 text-sm">
            <SkeletonLine className="w-4/5" />
            <SkeletonLine className="w-3/5" />
            <SkeletonLine className="w-2/5" />
          </div>
        </>
      )}
    </div>
  );
}

/** The events page's three views at once: the school's own campus map, with its list and its month over it. */
function ViewsPicture({ previews, isLoading }: { previews: FeaturePreviews | null; isLoading: boolean }) {
  const school = useRequestSchool();
  const hasMap = hasCampusWorld(school);
  if (!hasMap && !previews && !isLoading) return null;
  const events = previews?.events ?? [];
  const month = previews || isLoading ? (
    // On a phone the map takes the month's place.
    <Panel className={cn("h-64 w-59 shrink-0 p-2", hasMap && "max-md:hidden")}>
      {previews ? <MonthPreviewCalendar month={previews.month} /> : <Skeleton className="size-full" />}
    </Panel>
  ) : null;
  return (
    <Inert
      className={cn(
        "relative flex flex-1 flex-col items-center gap-3 md:flex-row md:items-end md:justify-between",
        // What the list and the month leave open: over the list on a phone, and past its side over the month from there up.
        hasMap ? "mt-1 min-h-50 p-3 pt-50 [--open-x:50%] [--open-y:100px] md:min-h-100 md:p-4 md:[--open-x:calc(50%_+_158px)] md:[--open-y:62px] md:rtl:[--open-x:calc(50%_-_158px)]" : "px-5 pb-5",
      )}
    >
      {hasMap ? <CampusScene school={school} counts={previews?.places ?? []} className="absolute inset-0" /> : null}
      {isLoading || events.length > 0 ? (
        <Panel className={cn("w-full pb-0.5", hasMap ? "md:w-75" : "md:flex-1")}>
          {isLoading ? places(PREVIEW_COUNTS.events).map((index) => <ListedEvent key={index} event={null} />) : events.map((event) => <ListedEvent key={event.id} event={event} />)}
        </Panel>
      ) : null}
      {month}
    </Inert>
  );
}

/** An open position as the positions page words it, a line of title and one of club. */
function OpenPosition({ position }: { position: PositionPreview | null }) {
  const { t, i18n } = useTranslation();
  const now = usePageClock();
  const { getSchoolTimezone } = useSchoolDirectory();
  const school = useRequestSchool();
  const due = position && positionDeadlineLabel(position, { t, locale: i18n.language, timeZone: getSchoolTimezone(school), now: now(), inWords: true });
  return (
    <Item variant="muted" size="xs">
      <ItemMedia>
        {position ? <AvatarStack avatars={[{ src: position.club_logo_url ?? null, name: position.club_name }]} decorative /> : <Skeleton className="size-9 rounded-full" />}
      </ItemMedia>
      <ItemContent className="min-h-11 justify-center gap-0">
        {position ? (
          <>
            <ItemTitle className="line-clamp-1" dir="auto">{position.title}</ItemTitle>
            <ItemDescription className="line-clamp-1" dir="auto">{position.club_name}</ItemDescription>
          </>
        ) : (
          <>
            <ItemTitle className="w-full"><SkeletonLine className="w-3/5" /></ItemTitle>
            <SkeletonLine className="w-2/5" />
          </>
        )}
      </ItemContent>
      {due ? <Badge variant="soon" size="lg">{due}</Badge> : null}
    </Item>
  );
}

function PositionsPicture({ positions, isLoading }: { positions: PositionPreview[] | null; isLoading: boolean }) {
  const { t } = useTranslation();
  if (!positions && !isLoading) return null;
  return (
    <CardPicture>
      <Stack gap={2}>
        {positions === null
          ? places(PREVIEW_COUNTS.positions).map((index) => <OpenPosition key={index} position={null} />)
          : positions.length > 0
            ? positions.map((position) => <OpenPosition key={position.id} position={position} />)
            : <ItemRow variant="muted" size="xs" media={<IconTile icon={Briefcase} />} title={t("positions.clubEmptyTitle")} target={null} />}
      </Stack>
    </CardPicture>
  );
}

/** A poster, and what Wat2Do reads on it. */
function PosterPicture({ event, isLoading }: { event: EventPreview | null; isLoading: boolean }) {
  const { t, i18n } = useTranslation();
  const now = usePageClock();
  const { getSchoolTimezone } = useSchoolDirectory();
  const school = useRequestSchool();
  if (!event && !isLoading) return null;
  const poster = event?.image?.kind === "poster" ? event.image.src : null;
  const details = event && [
    [t("filters.title"), event.title],
    [t("forms.poster.date"), formatCardDate(event, getSchoolTimezone(school), i18n.language, new Date(now()))],
    [t("forms.poster.place"), event.location],
  ];
  return (
    <CardPicture>
      <Stack direction="horizontal" gap={4} align="center">
        {event ? <ImageTile size="poster-lg" src={poster} kind="poster" fallback={<ImageUp className="size-6 text-muted-foreground" />} /> : <Skeleton className="h-33 w-26 shrink-0 rounded-lg" />}
        {details ? (
          <dl className="grid min-w-0 flex-1 gap-1.5 text-sm">
            {details.map(([label, value]) => (
              <div key={label} className="flex items-start gap-2">
                <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
                <div className="line-clamp-2 min-w-0" dir="auto">
                  <dt className="me-1.5 inline font-medium">{label}</dt>
                  <dd className="inline text-muted-foreground">{value}</dd>
                </div>
              </div>
            ))}
          </dl>
        ) : (
          <div className="min-w-0 flex-1 space-y-1.5 text-sm">{places(3).map((index) => <SkeletonLine key={index} className="w-4/5" />)}</div>
        )}
      </Stack>
    </CardPicture>
  );
}

/** An event's reminder, and the two buttons that keep one. */
function ReminderPicture({ event, isLoading }: { event: EventPreview | null; isLoading: boolean }) {
  const { t, i18n } = useTranslation();
  return (
    <CardPicture>
      <Stack gap={3}>
        {event || isLoading ? (
          <Item variant="muted" size="xs">
            <ItemMedia>
              {event ? <ImageTile size="lg" src={event.image?.src ?? null} kind={event.image?.kind ?? "poster"} fallback={null} /> : <Skeleton className="size-14" />}
            </ItemMedia>
            <ItemContent className="min-h-16 justify-center gap-0">
              {event ? (
                <>
                  <ItemTitle>{t("events.startsIn", { time: formatStartsIn(REMINDER_MINUTES, i18n.language) })}</ItemTitle>
                  <ItemDescription className="line-clamp-1" dir="auto">{event.title}</ItemDescription>
                  <ItemDescription className="line-clamp-1" dir="auto">{event.location}</ItemDescription>
                </>
              ) : places(3).map((index) => <SkeletonLine key={index} className="w-3/5" />)}
            </ItemContent>
          </Item>
        ) : null}
        <FormGrid columns={2} collapse={false} className="gap-2">
          <Button type="button" variant="primary"><CalendarCheck />{t("events.going")}</Button>
          <Button type="button" variant="secondary"><Bookmark />{t("events.savedEvents.save")}</Button>
        </FormGrid>
      </Stack>
    </CardPicture>
  );
}

/**
 * What Wat2Do does, a card for each thing, with a small picture of it made of
 * the app's own pieces and this school's own events, clubs and positions. The
 * pictures are decoration: the words say it all.
 */
export function FeatureCards({ previews = null, isLoading = false }: FeatureCardsProps) {
  const { t, i18n } = useTranslation();
  const school = useRequestSchool();
  const { schools, getSchoolName } = useSchoolDirectory();
  const count = (value: number) => value.toLocaleString(i18n.language);
  const logos = previews?.clubs?.logos ?? [];
  const clubsText = [
    previews?.clubs && t("contact.features.clubs.count", { clubs: count(previews.clubs.count), school: getSchoolName(school) }),
    t("contact.features.clubs.desc"),
  ].filter(Boolean).join(" ");

  return (
    <FormGrid columns={3} className="gap-3.5">
      <FeatureCard title={t("contact.features.discover.title")} text={t("contact.features.discover.desc")} className="pb-0 md:col-span-2 lg:row-span-2">
        <ViewsPicture previews={previews} isLoading={isLoading} />
      </FeatureCard>

      <FeatureCard
        title={t("contact.features.schools.title")}
        text={schools.length > 0 ? t("contact.features.schools.desc", { schools: count(schools.length) }) : undefined}
      >
        <CardPicture>
          <div className="grid max-w-sm grid-cols-6 gap-2.5">
            {CREST_SCHOOLS.map((slug) => <SchoolIcon key={slug} school={slug} size="tile" />)}
          </div>
        </CardPicture>
      </FeatureCard>

      <FeatureCard title={t("contact.features.positions.title")}>
        <PositionsPicture positions={previews?.positions ?? null} isLoading={isLoading} />
      </FeatureCard>

      <FeatureCard
        title={t("contact.features.clubs.title")}
        // Room for the two lines most schools' names make, so the logos stay where their placeholders were.
        text={<span className="block min-h-[2lh]">{isLoading ? <SkeletonLine className="w-4/5" /> : clubsText}</span>}
      >
        {isLoading || logos.length > 0 ? (
          <CardPicture>
            <div className="grid max-w-sm grid-cols-5 gap-3">
              {isLoading
                ? places(PREVIEW_COUNTS.logos).map((index) => <Skeleton key={index} className="aspect-square rounded-full" />)
                : logos.map((logo) => <AvatarStack key={logo} size="fill" avatars={[{ src: logo }]} decorative />)}
            </div>
          </CardPicture>
        ) : null}
      </FeatureCard>

      <FeatureCard title={t("contact.features.submit.title")} text={t("contact.features.submit.desc")}>
        <PosterPicture event={previews?.poster ?? null} isLoading={isLoading} />
      </FeatureCard>

      <FeatureCard title={t("contact.features.account.title")} text={t("contact.features.account.desc")} className="md:max-lg:col-span-2">
        <ReminderPicture event={previews?.reminder ?? null} isLoading={isLoading} />
      </FeatureCard>
    </FormGrid>
  );
}
