import premium from "../../../../../backend/controlbox/premium.json" with { type: "json" };

/**
 * Whether the tier is open to everybody, signed in or not. It is the server's
 * own switch (`open` in `premium.json`), so the pages and the API open together.
 */
export const CAREER_TIER_OPEN: boolean = premium.open;
