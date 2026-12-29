import type { components } from "@/shared/generated/api-types";

type Challenge = components["schemas"]["SiteMessageChallenge"];

/**
 * Solves the challenge a message needs (ALTCHA, <https://altcha.org>) and
 * writes it down for the API with its solution. It takes a moment of hashing,
 * which the browser does off the main thread, and nothing from the visitor.
 */
export async function solveProofOfWork(challenge: Challenge): Promise<string> {
  // Few visitors write to us, so the solver comes with the first message.
  const [{ solveChallenge }, { deriveKey }] = await Promise.all([
    import("altcha-lib"),
    import("altcha-lib/algorithms/web/pbkdf2"),
  ]);
  const solution = await solveChallenge({ challenge, deriveKey });
  if (!solution) throw new Error("The proof of work took too long");
  return btoa(JSON.stringify({ challenge, solution }));
}
