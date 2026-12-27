import { useMediaQuery } from "@/shared/hooks/useMediaQuery";

/** Touch and stylus pointers, which have no hover state. */
export const COARSE_POINTER_MEDIA = "(hover: none), (pointer: coarse)";

/**
 * Whether the device is driven by a coarse pointer (touch), known from the
 * first client render on (`useMediaQuery`).
 *
 * Used to suppress autofocus on touch: focusing an input on mount pops the
 * on-screen keyboard and makes mobile browsers scroll and scale into the field
 * before the user has chosen to type.
 */
export function useCoarsePointer(): boolean {
  return useMediaQuery(COARSE_POINTER_MEDIA);
}
