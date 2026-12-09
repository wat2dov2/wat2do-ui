/**
 * Owns global modal subscriptions and rendering so modal toggles do not
 * re-render route page content. Modal-only handlers (promote fallback,
 * submit close, onboarding open, clear filters) live here, and so does the
 * sign-in dialog a form opens when it is sent signed out.
 */

import { useCallback, useEffect, useState } from "react";
import { updateEventAPI } from "@/features/events/api/events.api";
import { useUIStore } from "@/shared/store/ui.store";
import { useFilterActions } from "@/features/search/hooks/useFilterState";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { eventToFormData, getEventCategory } from "@/shared/utils/event";
import type { EventFormData } from "@/shared/types";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";

type SubmitEventModalComponent =
  typeof import("@/features/events/components/SubmitEventModal").SubmitEventModal;
type CommandPaletteComponent =
  typeof import("@/shared/components/CommandPalette").CommandPalette;
type SignInDialogComponent =
  typeof import("@/features/auth/components/SignInDialog").SignInDialog;

export function ModalContainer() {
  const { getSchoolTimezone } = useSchoolDirectory();
  const { profileCompleted } = useAuthState();

  const showCommandPalette = useUIStore((s) => s.showCommandPalette);
  const setShowCommandPalette = useUIStore((s) => s.setShowCommandPalette);
  const setShowFilterDropdown = useUIStore((s) => s.setShowFilterDropdown);
  const editingEvent = useUIStore((s) => s.editingEvent);
  const clearEditingEvent = useUIStore((s) => s.clearEditingEvent);
  const [SubmitEventModal, setSubmitEventModal] =
    useState<SubmitEventModalComponent | null>(null);
  const [CommandPalette, setCommandPalette] =
    useState<CommandPaletteComponent | null>(null);
  const signInPrompt = useUIStore((s) => s.signInPrompt);
  const settleSignInPrompt = useUIStore((s) => s.settleSignInPrompt);
  const [SignInDialog, setSignInDialog] =
    useState<SignInDialogComponent | null>(null);

  const { clearAllFilters } = useFilterActions();

  useEffect(() => {
    if (!editingEvent || SubmitEventModal) return;
    let cancelled = false;
    void import("@/features/events/components/SubmitEventModal").then((module) => {
      if (!cancelled) setSubmitEventModal(() => module.SubmitEventModal);
    });
    return () => {
      cancelled = true;
    };
  }, [SubmitEventModal, editingEvent]);

  useEffect(() => {
    if (!showCommandPalette || CommandPalette) return;
    let cancelled = false;
    void import("@/shared/components/CommandPalette").then((module) => {
      if (!cancelled) setCommandPalette(() => module.CommandPalette);
    });
    return () => {
      cancelled = true;
    };
  }, [CommandPalette, showCommandPalette]);

  // Signed in some other way meanwhile (the emailed link, in another tab): the form goes ahead.
  useEffect(() => {
    if (signInPrompt && profileCompleted) settleSignInPrompt(true);
  }, [profileCompleted, settleSignInPrompt, signInPrompt]);

  useEffect(() => {
    if (!signInPrompt || SignInDialog) return;
    let cancelled = false;
    void import("@/features/auth/components/SignInDialog").then((module) => {
      if (!cancelled) setSignInDialog(() => module.SignInDialog);
    });
    return () => {
      cancelled = true;
    };
  }, [SignInDialog, signInPrompt]);

  const handleSubmitEventClose = useCallback(() => {
    clearEditingEvent();
  }, [clearEditingEvent]);

  const loadEventForEdit = useCallback(
    async (eventId: number): Promise<EventFormData> => {
      const [{ fetchEventById }, { fetchEventTicketing }] = await Promise.all([
        import("@/features/events/api/events.api"),
        import("@/features/tickets/api/tickets.api"),
      ]);
      // The form holds the event's tickets too, which its club's team edits there.
      const [fullEvent, ticketing] = await Promise.all([
        fetchEventById(eventId),
        fetchEventTicketing(eventId),
      ]);
      fullEvent.category = getEventCategory(fullEvent);
      return eventToFormData(fullEvent, getSchoolTimezone(fullEvent.school), ticketing);
    },
    [getSchoolTimezone],
  );

  return (
    <>
      {editingEvent && SubmitEventModal ? (
        <SubmitEventModal
          isOpen
          onClose={handleSubmitEventClose}
          canCreateEvents
          editEventId={editingEvent.id}
          loadEventForEdit={loadEventForEdit}
          onUpdate={updateEventAPI}
        />
      ) : null}

      {signInPrompt && SignInDialog ? (
        <SignInDialog onSettled={settleSignInPrompt} />
      ) : null}

      {showCommandPalette && CommandPalette ? (
        <CommandPalette
          isOpen
          onOpenChange={setShowCommandPalette}
          setShowFilterDropdown={setShowFilterDropdown}
          onClearAllFilters={clearAllFilters}
          isAuthenticated={profileCompleted}
        />
      ) : null}
    </>
  );
}
