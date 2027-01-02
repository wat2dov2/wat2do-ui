import { useCallback, useEffect, useMemo, useReducer, useRef, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useRequireSignIn } from "@/features/auth";
import { clubDirectoryQueryOptions, useOwnClub } from "@/features/clubs";
import { useEventsStore } from "@/features/events/store/events.store";
import { readPositionPoster, submitPosition } from "@/features/positions/api/positions.api";
import { getCurrentSchool, resolveSchool } from "@/shared/constants/schools";
import { queryKeys } from "@/shared/lib/queryKeys";
import { getApiErrorMessage } from "@/shared/services/apiClient";
import type { PositionPoster, PosterListener } from "@/shared/services/uploadService";
import { useImageFile } from "@/shared/hooks/useImageFile";
import { useImageParse } from "@/shared/hooks/useImageParse";
import { useQuickUi } from "@/shared/store/quickUi.store";
import type { PosterDetail } from "@/shared/utils/posterDetails";
import { isEmailAddress } from "@/shared/utils/email";
import { fillUnchanged } from "@/shared/utils/fillUnchanged";
import { completeLink } from "@/shared/utils/url";
import type { ApiPositionCreate } from "@/shared/generated";

interface SubmissionState {
  data: ApiPositionCreate;
  busy: boolean;
  error: string | null;
  submitted: boolean;
  /** The club's own team published it straight away; anyone else's waits for review. */
  published: boolean;
  /** The form opens once an image was picked or the upload was skipped. */
  formOpen: boolean;
  /** A submit was tried, so what is missing or wrong shows in its field. */
  triedToSend: boolean;
}
const NO_ERRORS: Partial<Record<"club" | "title" | "description" | "link" | "contact", string>> = {};
/** Every field the form needs is its own, and each says what it is missing. */
const NOTHING_TO_CHECK: PosterDetail[] = [];
type Action =
  | { type: "edit"; data: Partial<ApiPositionCreate> }
  | { type: "fill"; before: ApiPositionCreate; found: Partial<ApiPositionCreate> }
  | { type: "state"; value: Partial<Omit<SubmissionState, "data">> };
function reducer(state: SubmissionState, action: Action): SubmissionState {
  if (action.type === "fill") return { ...state, data: fillUnchanged(state.data, action.before, action.found) };
  return action.type === "edit" ? { ...state, data: { ...state.data, ...action.data }, error: null } : { ...state, ...action.value };
}

export function usePositionSubmission() {
  const { t } = useTranslation();
  // The form reads the source link itself, completing one without https, instead of the browser refusing it.
  const readsLink = useQuickUi();
  const requireSignIn = useRequireSignIn();
  const schoolFilter = useEventsStore(state => state.schoolFilter);
  const school = resolveSchool(schoolFilter ?? getCurrentSchool());
  const queryClient = useQueryClient();
  // A club owner adds positions only for their own club, so theirs is the one club on offer.
  const ownClub = useOwnClub();
  const ownClubId = ownClub?.clubId ?? null;
  const [state, dispatch] = useReducer(reducer, {
    data: { club_id: ownClubId ?? 0, title: "", description: "", position_type: "general", requirements: [], source_url: "", is_paid: null },
    busy: false, error: null, submitted: false, published: false, formOpen: false, triedToSend: false,
  });
  const schoolClubs = useQuery({
    ...clubDirectoryQueryOptions(school),
    select: (directory) => directory.items,
    enabled: ownClubId == null,
  });
  const ownClubRecord = ownClub?.club;
  const clubs = useMemo(
    () => (ownClubId == null ? schoolClubs.data ?? [] : ownClubRecord ? [ownClubRecord] : []),
    [ownClubId, ownClubRecord, schoolClubs.data],
  );
  const edit = useCallback((data: Partial<ApiPositionCreate>) => dispatch({ type: "edit", data }), []);
  // The signed-in profile can arrive after the form first draws.
  useEffect(() => {
    if (ownClubId != null) edit({ club_id: ownClubId });
  }, [ownClubId, edit]);
  const openForm = useCallback(() => dispatch({ type: "state", value: { formOpen: true } }), []);
  const image = useImageFile();
  const { holdImage } = image;
  const openWithPoster = useCallback((file: File, stored: Promise<string | null>) => {
    holdImage(file, stored);
    openForm();
  }, [holdImage, openForm]);
  const parse = useCallback(
    (file: File, listener: PosterListener<PositionPoster>) => readPositionPoster(file, school, listener),
    [school],
  );
  // What the form opened with or a poster filled in: a field that still holds it is the poster's to fill.
  const untouchedRef = useRef(state.data);
  const fillFromPoster = useCallback((poster: PositionPoster) => {
    const { club_id: readClubId, ...details } = poster;
    const found = ownClubId == null && readClubId != null ? { ...details, club_id: readClubId } : details;
    const before = untouchedRef.current;
    untouchedRef.current = { ...before, ...found };
    dispatch({ type: "fill", before, found });
    return NOTHING_TO_CHECK;
  }, [ownClubId]);
  const parseCopy = useMemo(() => ({
    failedTitle: t("positions.imageParseFailed"),
    failedDescription: t("positions.imageParseFailedDescription"),
  }), [t]);
  const imageParse = useImageParse({
    active: !state.submitted, copy: parseCopy, parse, onPicked: openWithPoster, onRead: fillFromPoster,
  });
  const { club_id: clubId, title, description, source_url: typedLink, contact_email: contact } = state.data;
  const sourceUrl = completeLink(typedLink)?.url;
  const errors = {
    club: clubs.some(club => club.id === clubId) ? undefined : t("forms.clubRequired"),
    title: title.trim() ? undefined : t("forms.titleRequired"),
    description: description.trim() ? undefined : t("forms.fieldRequired"),
    link: sourceUrl ? undefined : t("forms.linkNeeded"),
    contact: !contact?.trim() || isEmailAddress(contact) ? undefined : t("forms.emailNeeded"),
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    dispatch({ type: "state", value: { triedToSend: true } });
    // The form brings the first marked field into view.
    if (state.busy || !sourceUrl || Object.values(errors).some(Boolean)) return;
    const data = { ...state.data, source_url: sourceUrl };
    edit({ source_url: sourceUrl });
    // Anyone can fill in a position; it is sent by a signed-in account.
    if (!(await requireSignIn())) return;
    dispatch({ type: "state", value: { busy: true, error: null } });
    try {
      const sourceImageUrl = await image.storeImage(null);
      const submission = await submitPosition({ ...data, source_image_url: sourceImageUrl, requirements: data.requirements?.map(value => value.trim()).filter(Boolean) });
      const published = submission.status === "approved";
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: published ? queryKeys.positions.all : queryKeys.positionSubmissions.all }),
        // It shows on the profile, under the positions they submitted.
        queryClient.invalidateQueries({ queryKey: queryKeys.mySubmissions.all }),
      ]);
      dispatch({ type: "state", value: { submitted: true, published } });
    } catch (error) {
      dispatch({ type: "state", value: { error: getApiErrorMessage(error) } });
    } finally {
      dispatch({ type: "state", value: { busy: false } });
    }
  };
  return { ...state, errors: state.triedToSend ? errors : NO_ERRORS, school, clubs, isClubFixed: ownClubId != null, clubsFailed: schoolClubs.isError, retryClubs: schoolClubs.refetch, edit, image, imageParse, openForm, readsLink, submit };
}
