"use client";

import Image from "next/image";
import { useTranslation } from "react-i18next";
import imgLogo from "@/assets/wat2do-logo-auth.webp";
import { controlBox } from "@/shared/config/controlBox";
import type { Event } from "@/shared/types";
import { LazyImage } from "@/shared/ui/lazy-image";
import { Skeleton } from "@/shared/ui/skeleton";
import { posterThumbnailUrl } from "@/shared/utils/media";

const COLUMNS = 3;

interface AuthHeroPanelProps {
  /** Upcoming events whose posters fill the mosaic (server-fetched; empty shows the brand fallback). */
  events?: Event[];
  isLoading?: boolean;
}

/**
 * The poster mosaic beside the sign-in card: the school's upcoming posters in
 * three columns of large tiles (Tony, 2026-12-01: "a basic mosaic where the
 * individual squares aren't as small as the landing hero"). The middle column
 * sits half a tile higher, and the mosaic runs past the panel's edges.
 */
export function AuthHeroPanel({ events = [], isLoading = false }: AuthHeroPanelProps) {
  const { t } = useTranslation();
  const tiles = isLoading
    ? Array.from({ length: controlBox.eventDiscovery.previewEventCount }, () => null)
    : events;
  const columns = Array.from({ length: COLUMNS }, (_, column) =>
    tiles.filter((_, index) => index % COLUMNS === column),
  );

  return (
    <section
      aria-label={t("auth.heroTitle")}
      className="hidden lg:flex relative flex-1 min-h-full bg-gradient-to-br from-primary/[0.06] via-secondary/30 to-secondary/60 border-l border-border justify-center items-center overflow-hidden"
    >
      {tiles.length > 0 ? (
        <div
          className="absolute inset-y-0 -inset-x-6 grid grid-cols-3 gap-4 px-4"
          data-testid="auth-preview-events"
          aria-busy={isLoading}
        >
          {columns.map((column, columnIndex) => (
            <div
              key={columnIndex}
              className={columnIndex === 1 ? "-mt-[18%] space-y-4" : "mt-[6%] space-y-4"}
            >
              {column.map((event, index) =>
                event ? (
                  <div
                    key={event.id}
                    className="relative aspect-[4/5] overflow-hidden rounded-2xl bg-muted shadow-sm ring-1 ring-black/5"
                    data-event-id={event.id}
                  >
                    <LazyImage
                      src={event.source_image_url ? posterThumbnailUrl(event.source_image_url) : null}
                      fallbackSrc={event.source_image_url}
                      alt=""
                      loading="eager"
                      className="absolute inset-0"
                    />
                  </div>
                ) : (
                  <Skeleton key={index} className="aspect-[4/5] w-full rounded-2xl" />
                ),
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="flex flex-col items-center text-center space-y-4 py-12 px-8">
          <Image
            alt={t("common.logo")}
            width={57}
            height={40}
            className="h-10 w-[57px] object-contain opacity-90"
            src={imgLogo}
          />
          <p className="text-sm text-muted-foreground max-w-[280px]">
            {t("auth.heroEmpty")}
          </p>
        </div>
      )}
    </section>
  );
}
