import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthState, useSessionKnown } from "@/features/auth/hooks/useAuthState";
import {
  clearNarrowingFilterState,
  isSameFilterState,
  storeStatesToFilterState,
} from "@/features/search/api/filterService";
import {
  deleteEventFilters,
  dismissSavedFilters,
  fetchSavedEventFilters,
  forgetSyncedSavedFilters,
  localSavedFiltersSnapshot,
  readDismissedSavedFilters,
  readLocalSavedFilters,
  releaseSavedFiltersPending,
  saveEventFilters,
  reconcileWithAccount,
  savableFilterState,
  savedFiltersPrompt,
  subscribeLocalSavedFilters,
  writeLocalSavedFilters,
} from "@/features/search/api/savedFilters";
import { useSearchStore } from "@/features/search/store/search.store";
import { queryKeys } from "@/shared/lib/queryKeys";
import type { FilterState } from "@/shared/types";

/** How long the bar says "Filters saved" (or cleared) before it goes. */
const CONFIRMATION_MS = 2500;

/** Schools whose saved set this page load already applied, so a return to the page keeps the reader's changes. */
const appliedThisLoad = new Set<string>();

function currentFilters(): FilterState {
  return storeStatesToFilterState(useSearchStore.getState());
}

/** The page still shows no narrowing filter: a saved set may replace it. */
function showsNoFilters(): boolean {
  const current = currentFilters();
  return isSameFilterState(current, clearNarrowingFilterState(current));
}

function applySavedFilters(filters: FilterState) {
  const current = currentFilters();
  useSearchStore.getState().setFilterState(
    { ...filters, searchQuery: current.searchQuery, sortBy: current.sortBy, sortOrder: current.sortOrder },
    "saved",
  );
}

if (typeof window !== "undefined") {
  window.addEventListener("auth-user-logout", () => forgetSyncedSavedFilters());
}

/**
 * Saved filters for `school`'s events page: applies the saved set once per page
 * load (this device's copy before the first paint after hydration, then the
 * account's copy for a signed-in reader, unless the reader has changed the
 * filters meanwhile), and drives the bottom bar that offers to save, update or
 * clear the set.
 */
export function useSavedEventFilters(school: string) {
  const queryClient = useQueryClient();
  const { userId } = useAuthState();
  const sessionKnown = useSessionKnown();
  const local = useSyncExternalStore(
    subscribeLocalSavedFilters,
    () => localSavedFiltersSnapshot(school),
    () => undefined,
  );
  const queryKey = useMemo(() => queryKeys.savedEventFilters.bySchool(userId ?? "", school), [userId, school]);

  useLayoutEffect(() => {
    if (appliedThisLoad.has(school)) return;
    const record = readLocalSavedFilters(school);
    appliedThisLoad.add(school);
    if (record?.filters && showsNoFilters()) applySavedFilters(record.filters);
  }, [school]);

  const account = useQuery({
    queryKey,
    queryFn: () => fetchSavedEventFilters(school),
    enabled: Boolean(userId),
    staleTime: Number.POSITIVE_INFINITY,
  });

  // The account's set wins over this device's copy, unless the reader moved the filters meanwhile.
  useEffect(() => {
    if (!account.isSuccess) return;
    const answer = reconcileWithAccount(readLocalSavedFilters(school), account.data, currentFilters());
    if ("upload" in answer) {
      // A set saved before signing in becomes the account's.
      void saveEventFilters(school, answer.upload).then(() => {
        writeLocalSavedFilters(school, { filters: answer.upload, synced: true });
        queryClient.setQueryData(queryKey, answer.upload);
      });
      return;
    }
    writeLocalSavedFilters(school, answer.local);
    if (answer.show) useSearchStore.getState().setFilterState(answer.show, "saved");
  }, [account.isSuccess, account.data, school, queryClient, queryKey]);

  // The results may show once nothing more can change them: the account answered, or there is no account.
  useEffect(() => {
    if (!sessionKnown) return;
    if (!userId || account.isSuccess || account.isError) releaseSavedFiltersPending();
  }, [sessionKnown, userId, account.isSuccess, account.isError]);

  const remember = useCallback((filters: FilterState | null) => {
    const record = filters ? { filters, synced: Boolean(userId) } : userId ? { filters: null, synced: true } : undefined;
    writeLocalSavedFilters(school, record);
    if (userId) queryClient.setQueryData(queryKey, filters);
  }, [queryClient, queryKey, school, userId]);

  const save = useMutation({
    mutationFn: async () => {
      const filters = savableFilterState(currentFilters());
      if (userId) await saveEventFilters(school, filters);
      return filters;
    },
    onSuccess: remember,
  });

  const forget = useMutation({
    mutationFn: async () => {
      if (userId) await deleteEventFilters(school);
    },
    onSuccess: () => remember(null),
  });

  const saved = userId && account.isSuccess ? account.data : local?.filters ?? null;
  const current = useSearchStore(useShallow(storeStatesToFilterState));
  // Only the reader's own changes count; a saved set applied on load does not.
  const changedByReader = useSearchStore((state) => state.queryRevision > 0);
  const [dismissed, setDismissed] = useState(readDismissedSavedFilters);
  const [confirmation, setConfirmation] = useState<"saved" | "cleared" | null>(null);
  const confirmationTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(confirmationTimer.current), []);
  const showConfirmation = (kind: "saved" | "cleared") => {
    clearTimeout(confirmationTimer.current);
    setConfirmation(kind);
    confirmationTimer.current = setTimeout(() => setConfirmation(null), CONFIRMATION_MS);
  };

  return {
    /** What the bottom bar offers now, or null while it has nothing to ask. */
    prompt: confirmation ? null : savedFiltersPrompt(current, saved, { changedByReader, dismissed }),
    /** "Filters saved" or "Saved filters cleared" for a moment after either. */
    confirmation,
    /** Where a saved set is kept: on the reader's account, or only on this device. */
    keptOn: userId ? "account" as const : "device" as const,
    save: () => save.mutateAsync().then(() => showConfirmation("saved")),
    /** Forget the saved set; the filters on the page stay, and the bar does not ask about them again. */
    forget: () => forget.mutateAsync().then(() => {
      setDismissed(dismissSavedFilters(currentFilters()));
      showConfirmation("cleared");
    }),
    /** "Not now": this set is not offered again this session. */
    dismiss: () => setDismissed(dismissSavedFilters(currentFilters())),
    busy: save.isPending || forget.isPending,
  };
}
