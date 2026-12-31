import { useQuery } from "@tanstack/react-query";
import { useUserEmail } from "@/features/auth/hooks/useAuthState";
import { isPreviewAccount } from "@/features/auth/lib/previewAccount";
import { queryKeys } from "@/shared/lib/queryKeys";

/**
 * Whether the preview account is the one signed in; null while that is not
 * known and while nobody is signed in. Worked out in the browser, with no request.
 */
export function usePreviewAccount(): boolean | null {
  const email = useUserEmail();
  const { data } = useQuery({
    queryKey: queryKeys.previewAccount(email ?? ""),
    queryFn: () => isPreviewAccount(email!),
    enabled: email !== null,
    staleTime: Infinity,
  });
  return email === null ? null : (data ?? null);
}
