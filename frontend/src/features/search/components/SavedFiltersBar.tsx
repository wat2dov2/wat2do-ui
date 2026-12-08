import { useTranslation } from "react-i18next";
import { CircleCheck } from "lucide-react";
import type { useSavedEventFilters } from "@/features/search/hooks/useSavedEventFilters";
import { toast } from "@/shared/hooks/use-toast";
import { Button } from "@/shared/ui/button";
import { FloatingBar } from "@/shared/ui/floating-bar";
import { ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/shared/ui/item";
import { LoadingButton } from "@/shared/ui/loading-button";

interface SavedFiltersBarProps {
  savedFilters: ReturnType<typeof useSavedEventFilters>;
}

/**
 * The events page's bottom bar for saved filters: after the reader changes the
 * filters it offers to save them for next time (or to update the saved set,
 * or clear it), and says so for a moment once done.
 */
export function SavedFiltersBar({ savedFilters }: SavedFiltersBarProps) {
  const { t } = useTranslation();
  const { prompt, confirmation, keptOn, busy } = savedFilters;

  const run = (action: () => Promise<unknown>) => {
    action().catch(() => toast({ title: t("filters.savedFilters.failed"), variant: "destructive" }));
  };

  if (confirmation) {
    return (
      <FloatingBar role="status" aria-live="polite" data-testid="saved-filters-bar" reserveSpace={false}>
        <ItemMedia>
          <CircleCheck aria-hidden="true" className="size-5 text-success" />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{t(confirmation === "saved" ? "filters.savedFilters.saved" : "filters.savedFilters.cleared")}</ItemTitle>
        </ItemContent>
      </FloatingBar>
    );
  }
  if (!prompt) return null;

  const title = t(prompt === "save" ? "filters.savedFilters.savePrompt" : "filters.savedFilters.updatePrompt");
  return (
    <FloatingBar role="region" aria-label={title} data-testid="saved-filters-bar" reserveSpace={false}>
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription length="full">
          {prompt === "save" ? (
            t(keptOn === "account" ? "filters.savedFilters.onAccount" : "filters.savedFilters.onDevice")
          ) : (
            <Button type="button" variant="link" size="inline" disabled={busy} onClick={() => run(savedFilters.forget)}>
              {t("filters.savedFilters.clear")}
            </Button>
          )}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={savedFilters.dismiss}>
          {t("filters.savedFilters.notNow")}
        </Button>
        <LoadingButton type="button" size="sm" isLoading={busy} onClick={() => run(savedFilters.save)}>
          {t(prompt === "save" ? "forms.save" : "filters.savedFilters.update")}
        </LoadingButton>
      </ItemActions>
    </FloatingBar>
  );
}
