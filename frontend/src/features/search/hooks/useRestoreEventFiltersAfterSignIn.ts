import { useRestoreAfterSignIn } from "@/features/auth/hooks/useSignupPrompt";
import { normalizeFilterState, storeStatesToFilterState } from "@/features/search/api/filterService";
import { useSearchStore } from "@/features/search/store/search.store";
import { isEventBrowseView } from "@/shared/constants/eventFilters";

/**
 * The events page's filters and view go with an action asked on it (Save,
 * Notify me), and come back with the visitor once they have signed in to
 * finish it, as the reader's own choice, so an account's saved set never
 * replaces them.
 */
export function useRestoreEventFiltersAfterSignIn() {
  useRestoreAfterSignIn(
    "eventFilters",
    () => {
      const state = useSearchStore.getState();
      return { filters: storeStatesToFilterState(state), view: state.view };
    },
    (saved) => {
      if (!saved || typeof saved !== "object") return;
      const { filters, view } = saved as { filters?: unknown; view?: unknown };
      const store = useSearchStore.getState();
      if (filters && typeof filters === "object") {
        store.setFilterState(normalizeFilterState(filters as Parameters<typeof normalizeFilterState>[0]));
      }
      if (isEventBrowseView(view)) store.setView(view);
    },
  );
}
