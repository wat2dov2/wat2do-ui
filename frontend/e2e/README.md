# Frontend tests

Use Node 22, matching CI.

- `npm test` runs every `*.unit.spec.ts` without a browser or server.
- `npm run test:browser` runs the browser journeys against an already-running app at `http://127.0.0.1:3000`.
- `npm run test:browser -- --list` checks browser test collection without launching anything.

- `skeleton-layout.spec.ts` holds each page's data back, measures its loading state, releases the data and checks that every `data-skeleton-key` landmark keeps its box (within 1px) and that no layout shift is recorded, at 390x844 and 1440x900.
  CI runs it with the browser specs below in one job against a `PLAYWRIGHT_TEST=1` build, its tests shared out over three runners, so a test must not count on another one having run before it.
  `SKELETON_LAYOUT_REPORT=1` records the numbers and before/after screenshots without failing, `SKELETON_LAYOUT_CPU_THROTTLE=4` runs it at phone speed (CI does), and `SKELETON_LAYOUT_BASE_URL` points it at an app on another port.
  When a loading state or the page it stands in for changes, mark the matching boxes on both sides with the same `data-skeleton-key`.
  The events page's HTML carries only its first screen, so the spec also holds the browser's request for the complete feed (`/api/discovery`) and checks that nothing moves when it replaces that first screen, and that a search made before it arrives waits for it.
  It also fails that request: after its retries the first screen must stay, nothing may move when the Try again notice appears, and Try again must recover.

- `empty-pages.spec.ts` opens every page that can have nothing on it (events, clubs and positions with no result, an unknown campus, a page that does not exist, no tickets, no notifications), at phone and desktop size, light and dark, and uses the ways out: clearing the filters, past positions, and finding a campus.
  CI runs it in the same job and keeps a picture of each page, to be looked at when one changes.

- `open-school.spec.ts` reads a school whose campus events are open to everyone, signed out: Clubs only until the reader picks another host choice, in the server's HTML and the browser.
  CI runs it in the same job, since no live school can show it before launch and the hidden test school is not in the school directory.

- `events-map.spec.ts` opens a school's 3D campus map and another school's flat map, at phone and desktop size, takes the first out over the city and the world and back to campus, and checks that its pins hold every event with a place all the way and no two of their names touch, the cards of places on and off campus, the filters and the line about events with no place.
  CI runs it in the same job and keeps a picture of each state, since only a browser can draw a map.
- `message-bubble.spec.ts` sends a message from the bottom-right bubble, signed out and signed in, at phone and desktop size, light and dark, shows Minnie's steps and answer, or why there is none or why it did not go out, and who can help somebody in danger, and checks that the bubble stands under the back-to-top arrow and makes way for dialogs and the map, and that only the preview account has it.
  CI runs it in the same job and keeps a picture of each state.
- `search-suggestions.spec.ts` types in the search box of the events, positions and clubs pages, at phone and desktop size, light and dark, and checks what the list under it shows before and after the first letter, its keys, what a pick opens, that nothing under it moves, and that only the preview account has it.
  CI runs it in the same job and keeps a picture of each list.
- `cookie-choice.spec.ts` answers the cookie box and the data policy's own choice, signed out and signed in, at phone and desktop size, light and dark, and checks that Google Analytics waits for a yes, that a no stops it and takes its cookies away, and that the chosen answer stands out without moving anything.
  `about-page.spec.ts` opens the About page in the same sizes and themes.
  CI runs both in the same job and keeps a picture of each state.
- `reading-map.spec.ts` reads the About page as a visitor would and checks the one report sent as it is left, that nobody who refused cookies and no admin is counted, and the admin's reading map, at phone and desktop size, light and dark.
  CI runs it in the same job and keeps a picture of each state of the map.
- `theme.spec.ts` checks every frame the browser draws: dark for a visitor who never chose a theme, on a light device too, and light for one who saved light.
  `code-wait.spec.ts` checks that the code screen's countdown bar drains at one steady speed.
  CI runs both in the same job, since only a browser can show either.
- `day-without-hour.spec.ts` opens the card, the page, the calendar and the bell's reminder of an event whose hour nobody gave, and checks that each names the day alone, that its card is as tall as any other, and that on its day it is listed under today without "Live".
  CI runs it in the same job and keeps a picture of each.

The browser suite uses Next's experimental test mode for server-side API fixtures.
Run it against an app started with `PLAYWRIGHT_TEST=1`, with the local backend available for the API proxy boundary checks.
Agents must follow the browser/server restrictions in `AGENTS.md`.

## Keep tests that catch meaningful regressions

Browser-free checks cover filter composition, school-local dates and DST, cache races and recovery, complete directory loading, request boundaries, image output, initial HTML, and form payload validation.
CI discovers these by filename, so adding coverage does not require editing a script or workflow.

Browser journeys cover actions across the UI: sign-in, onboarding, filtering, navigation, submissions, attendance, club following, and administrative review.
Keep API-origin and authentication checks at the proxy boundary.
The backend suite owns endpoint validation, search, pagination, permissions, and persistence contracts.

Prefer assertions about visible content, actions, data, errors, and accessibility.
Keep layout checks when they protect usability, such as clipping, scrolling, or unreachable controls.
Avoid assertions that merely repeat Tailwind classes, border radii, decorative SVG coordinates, or old copy that must remain absent.
Wait for the expected UI state rather than sleeping for an arbitrary duration.

Do not check in generated screenshots or test-results.
Playwright captures failure screenshots automatically; an image saved without a comparison is not a visual regression test.
