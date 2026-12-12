/**
 * Kept Filters
 *
 * A list page's search and filters (events, clubs, positions), and the events
 * page's view, kept in this browser so a reload or a later visit opens the
 * page as the reader left it (Tony, 2026-12-09: filters persist by default,
 * and a reset button starts them over; 2026-12-12: "view should be saved").
 * Each page keeps one copy per school under its own storage key, so one
 * school's values (its buildings, its seasons) never reach another school's
 * page. A copy is plain JSON, read back through the page's own validation, so
 * a shape an older site saved or a filter since removed is dropped instead of
 * trusted. A page back at its defaults keeps no copy, and signing out forgets
 * every copy.
 *
 * The server draws every list with the defaults, so a copy comes back only
 * once the page has hydrated (`useKeptFilters`, before that frame paints);
 * until then keptFiltersInitScript hides the server's default results.
 */

import { useLayoutEffect } from "react";
import type { StoreApi } from "zustand";
import { KEPT_FILTERS_PENDING_ATTRIBUTE } from "@/shared/lib/keptFiltersInitScript";
import { StorageService } from "@/shared/services/storageService";
import { newlyAddedSince } from "@/shared/utils/date";

interface KeptFiltersState {
  /** Counts the reader's own searches and filter changes; a copy coming back is none of them. */
  queryRevision: number;
}

export interface KeptFiltersOptions<State extends KeptFiltersState> {
  storageKey: string;
  /** What a reload brings back, as plain JSON; null while the store holds the page's defaults. */
  keep: (state: State) => object | null;
  /**
   * The store's values from a kept copy: `kept` is unchecked JSON, so every
   * value is validated here and anything missing or invalid takes its default
   * (an empty copy gives the defaults).
   */
  restore: (kept: Record<string, unknown>) => Partial<State>;
  /**
   * The part of `restore` that comes back even when this visit searched or
   * filtered before the page named its school (a poster's link, a landing
   * preview): how the page shows its results (the events view), which none of
   * those choose. Validated like `restore`: null when the copy holds none.
   */
  restoreView?: (kept: Record<string, unknown>) => Partial<State> | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A kept object as read back: itself when it is a plain object, else empty (so every value takes its default). */
export function keptRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/**
 * The "New" filter as it comes back: it means added in the last day, so a kept
 * one starts that day from now, not from when it was picked.
 */
export function keptNewlyAddedSince(value: unknown): string | null {
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) ? newlyAddedSince() : null;
}

function readKept(storageKey: string): Record<string, unknown> {
  return keptRecord(StorageService.getItem<unknown>(storageKey, null));
}

/**
 * Keeps `store`'s filters per school from the moment a page names its school
 * (`keepFor`). The first time, its kept copy comes back, unless something
 * already searched or filtered on this visit (a poster's link, a sign-in
 * coming back): then what the page shows is kept instead, in the view the
 * reader left (`restoreView`). A later page for another school gets that
 * school's own copy, or the defaults. Every change is kept for the school the
 * store is on, and a change back to the defaults clears its copy. Returns
 * `keepFor`, the store's action.
 */
export function keepFiltersPerSchool<State extends KeptFiltersState>(
  store: StoreApi<State>,
  { storageKey, keep, restore, restoreView }: KeptFiltersOptions<State>,
): (school: string) => void {
  let school: string | null = null;
  let written: string | null = null;

  const write = (state: State) => {
    if (school === null) return;
    const copy = keep(state);
    const serialized = JSON.stringify(copy);
    if (serialized === written) return;
    written = serialized;
    const all = readKept(storageKey);
    if (copy === null) delete all[school];
    else all[school] = copy;
    if (Object.keys(all).length > 0) StorageService.setItem(storageKey, all);
    else StorageService.removeItem(storageKey);
  };
  store.subscribe(write);

  if (typeof window !== "undefined") {
    window.addEventListener("auth-user-logout", () => {
      written = null;
      StorageService.removeItem(storageKey);
    });
  }

  return (nextSchool) => {
    if (school === nextSchool) return;
    const previousSchool = school;
    school = nextSchool;
    written = null;
    const kept = readKept(storageKey)[nextSchool];
    // Another school's filters never carry over: its own copy comes back, or the defaults.
    if (previousSchool !== null) store.setState(restore(isRecord(kept) ? kept : {}));
    else if (store.getState().queryRevision === 0 && isRecord(kept)) store.setState(restore(kept));
    else {
      // The visit's own query stays, shown the way the reader left the page.
      const view = isRecord(kept) ? restoreView?.(kept) : null;
      if (view) store.setState(view);
      write(store.getState());
    }
    if (typeof document !== "undefined") document.documentElement.removeAttribute(KEPT_FILTERS_PENDING_ATTRIBUTE);
  };
}

/**
 * Puts a list page's kept filters (and view) for `school` back as the page
 * mounts, before it paints, and keeps every change after for that school.
 */
export function useKeptFilters(store: { getState: () => { keepFor: (school: string) => void } }, school: string) {
  useLayoutEffect(() => store.getState().keepFor(school), [store, school]);
}
