import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { InfiniteData, UseInfiniteQueryResult } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { EventCard, type EventCardExtras } from "@/features/events/components/EventCard";
import { EventCardSkeleton } from "@/features/events/components/EventCardSkeleton";
import { EventDetailsModal } from "@/features/events/components/EventDetailsModal";
import { PositionCard } from "@/features/positions/components/PositionCard";
import { PositionCardSkeleton } from "@/features/positions/components/PositionList";
import { PositionDetailsDrawer } from "@/features/positions/components/PositionDetailsDrawer";
import type { CareerEvent, CareerPage, CareerPosition } from "@/features/premium/api/premium.api";
import { LockedCards } from "@/features/premium/components/LockedCards";
import { CareerEventFacts, CareerPositionSchool } from "@/features/premium/components/CareerFacts";
import { SchoolNote } from "@/features/premium/components/SchoolNote";
import type { Join } from "@/features/premium/hooks/usePremium";
import { careerBadges, careerPosition, companyLine } from "@/features/premium/lib/careerCard";
import { CARD_GRID_CLASS } from "@/shared/constants/ui";
import { EmptyState } from "@/shared/feedback";
import { useIntersectionObserver } from "@/shared/hooks";
import type { ApiPremiumResponse } from "@/shared/generated";
import type { Event, Position } from "@/shared/types";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import imageDelivery from "../../../../../backend/controlbox/image_delivery.json" with { type: "json" };

/** The cards a visitor who has not joined can see (the server's `free_items`). */
const FREE_CARD_COUNT = 3;
const LOADING_CARD_COUNT = 12;

/** Two screens ahead, so the next page is usually there before the reader is. */
const NEXT_PAGE_MARGIN = "200%";

/** The loading cards that close a list with more to come. Coming near them loads the next page. */
function NextPage({ onNearEnd, children }: { onNearEnd: () => void; children: ReactNode }) {
  const { ref, hasIntersected } = useIntersectionObserver<HTMLSpanElement>({ rootMargin: NEXT_PAGE_MARGIN });
  useEffect(() => {
    if (hasIntersected) onNearEnd();
  }, [hasIntersected, onNearEnd]);
  return (
    <>
      <span ref={ref} aria-hidden="true" className="absolute" />
      {children}
    </>
  );
}

interface CareerListProps<T> {
  query: UseInfiniteQueryResult<InfiniteData<CareerPage<T>>>;
  /** Given while a filter or search is on. */
  onReset?: () => void;
}

/** What the end of the list needs to say how to go on. */
interface Offered {
  offer: ApiPremiumResponse;
  join: Join;
}

interface CareerCardsProps<T> extends CareerListProps<T> {
  /** Given for somebody who has not joined: the list ends after its free cards. */
  offered?: Offered;
  skeleton: ReactNode;
  renderCard: (item: T, index: number) => ReactNode;
}

/** One list of the career tier in the site's card grid: loading, empty, failed, a member's, or cut off after the free cards. */
function CareerCards<T extends { id: number }>({ offered, query, skeleton, renderCard, onReset }: CareerCardsProps<T>) {
  const { t } = useTranslation();
  const { fetchNextPage } = query;
  // Asked again while a page is on its way, it waits for that one.
  const loadNextPage = useCallback(() => void fetchNextPage({ cancelRefetch: false }), [fetchNextPage]);
  const pages = query.data?.pages;
  const items = pages?.flatMap((page) => page.items) ?? [];
  const total = pages?.[0]?.total ?? 0;

  if (query.isError && !pages) {
    return (
      <EmptyState
        role="alert"
        title={t("errorBoundary.title")}
        action={<Button variant="outline" onClick={() => void query.refetch()}>{t("common.tryAgain")}</Button>}
      />
    );
  }
  if (pages && total === 0) {
    return (
      <EmptyState
        variant="page"
        title={t("premium.list.emptyTitle")}
        description={t("premium.list.emptyText")}
        action={onReset ? <Button variant="outline" onClick={onReset}>{t("events.clearAllFilters")}</Button> : undefined}
      />
    );
  }
  const placeholders = (count: number) =>
    Array.from({ length: count }, (_, index) => <div key={`loading-${index}`} aria-hidden="true" className="h-full min-w-0">{skeleton}</div>);
  const cards = pages
    ? items.map((item, index) => <div key={item.id} role="listitem" className="h-full min-w-0">{renderCard(item, index)}</div>)
    : placeholders(offered ? FREE_CARD_COUNT : LOADING_CARD_COUNT);
  if (offered && (!pages || total > items.length)) {
    return <LockedCards {...offered} more={pages ? total - items.length : null}>{cards}</LockedCards>;
  }
  return (
    <div className={cn(CARD_GRID_CLASS, "relative isolate")} role="list" aria-busy={!pages}>
      {cards}
      {query.isFetchNextPageError ? (
        <div className="col-span-full flex justify-center py-6">
          <Button variant="outline" onClick={loadNextPage}>{t("common.tryAgain")}</Button>
        </div>
      ) : query.hasNextPage ? (
        <NextPage key={items.length} onNearEnd={loadNextPage}>{placeholders(LOADING_CARD_COUNT)}</NextPage>
      ) : null}
    </div>
  );
}

export function CareerEventCards({ query, offered, onReset }: CareerListProps<CareerEvent> & { offered?: Offered }) {
  const { t, i18n } = useTranslation();
  const { school: ownSchool } = useAuthState();
  const [opened, setOpened] = useState<Event | null>(null);
  const events = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);
  const extras = useMemo(
    () => new Map<number, EventCardExtras>(events.map((event) => [event.id, {
      note: <SchoolNote school={event.school} />,
      companies: companyLine(event.companies, i18n.language, t),
      badges: careerBadges(event, ownSchool, t),
    }])),
    [events, i18n.language, ownSchool, t],
  );
  const renderFacts = useCallback((shown: Event) => {
    const event = events.find((item) => item.id === shown.id);
    return event ? <CareerEventFacts event={event} /> : null;
  }, [events]);
  return (
    <>
      <CareerCards
        offered={offered}
        query={query}
        skeleton={<EventCardSkeleton companies />}
        onReset={onReset}
        renderCard={(event, index) => (
          <EventCard
            event={event}
            extras={extras.get(event.id)}
            onEventClick={setOpened}
            imagePriority={index < imageDelivery.first_row_image_count}
          />
        )}
      />
      <EventDetailsModal event={opened} onClose={() => setOpened(null)} allEvents={events} renderFacts={renderFacts} />
    </>
  );
}

export function CareerPositionCards({ query, onReset }: CareerListProps<CareerPosition>) {
  const [opened, setOpened] = useState<Position | null>(null);
  const items = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);
  const positions = useMemo(() => items.map(careerPosition), [items]);
  const openedItem = items.find((item) => item.id === opened?.id);
  return (
    <>
      <CareerCards
        query={query}
        skeleton={<PositionCardSkeleton />}
        onReset={onReset}
        renderCard={(position, index) => (
          <PositionCard
            position={positions[index]!}
            onPositionClick={setOpened}
            note={<SchoolNote school={position.school} />}
            imagePriority={index < imageDelivery.first_row_image_count}
          />
        )}
      />
      <PositionDetailsDrawer
        position={opened}
        onClose={() => setOpened(null)}
        positions={positions}
        onSelect={setOpened}
        school={openedItem ? <CareerPositionSchool position={openedItem} /> : null}
      />
    </>
  );
}
