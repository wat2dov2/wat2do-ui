/**
 * SHA-256 of the one address that previews what nobody else sees yet (Tony,
 * 2026-12-24): opening onboarding without signing in, the ten fast-app changes
 * and the message bubble (`useQuickUi`), and the career tier (`usePremiumOffer`).
 * Hashed so the site's code never prints it.
 */
export const PREVIEW_EMAIL_HASH =
  "bafbf89a54be701f709d2034ccb120235b2d99304871a2a78b73224e8a6a8421";

export async function isPreviewAccount(
  email: string,
  allowedHash = PREVIEW_EMAIL_HASH,
): Promise<boolean> {
  const bytes = new TextEncoder().encode(email.trim().toLowerCase());
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return hash === allowedHash;
}
