export const queryKeys = {
  admin: {
    all: ["admin"] as const,
    lists: (resource: string) => [...queryKeys.admin.all, resource, "list"] as const,
    list: (resource: string, filters: object) => [...queryKeys.admin.lists(resource), filters] as const,
    count: (resource: string) => [...queryKeys.admin.all, resource, "pending-count"] as const,
    submission: (id: string | null) => [...queryKeys.admin.all, "submission", id] as const,
    ingestionLatency: (days: number) => [...queryKeys.admin.all, "ingestion-latency", days] as const,
    readingMap: (page: string, days: number | null) => [...queryKeys.admin.all, "reading-map", page, days] as const,
  },
  meta: {
    all: ["meta"] as const,
    constants: () => [...queryKeys.meta.all, "constants"] as const,
    dailyReads: () => [...queryKeys.meta.all, "daily-reads"] as const,
  },
  schools: {
    all: ["schools"] as const,
    directory: () => [...queryKeys.schools.all, "directory"] as const,
  },
  clubs: {
    all: ["clubs"] as const,
    detail: (clubId: number) =>
      [...queryKeys.clubs.all, "detail", clubId] as const,
    allForSchool: (school: string | null | undefined) =>
      [...queryKeys.clubs.all, "all", school ?? ""] as const,
    claimLink: (token: string) => [...queryKeys.clubs.all, "claim-link", token] as const,
    mine: (userId: string) => [...queryKeys.clubs.all, "mine", userId] as const,
    counts: (clubId: number) => [...queryKeys.clubs.all, "counts", clubId] as const,
    campus: (school: string, userId: string) => [...queryKeys.clubs.all, "campus", school, userId] as const,
  },
  positions: {
    stats: (school: string) => [...queryKeys.positions.all, "stats", school] as const,
    all: ["positions"] as const,
    list: (filters: Record<string, unknown>) =>
      [...queryKeys.positions.all, "list", filters] as const,
    allForSchool: (school: string) =>
      [...queryKeys.positions.all, "all", school] as const,
    past: (school: string) =>
      [...queryKeys.positions.all, "past", school] as const,
    detail: (positionId: number) =>
      [...queryKeys.positions.all, "detail", positionId] as const,
    byClub: (clubId: number, school: string) =>
      [
        ...queryKeys.positions.all,
        "by-club",
        clubId,
        school,
      ] as const,
  },
  competitorPainPoints: {
    all: ["competitor-pain-points"] as const,
    list: (page: number, filters: object) => [...queryKeys.competitorPainPoints.all, page, filters] as const,
    reports: (page: number) => [...queryKeys.competitorPainPoints.all, "reports", page] as const,
    features: (status: string) => [...queryKeys.competitorPainPoints.all, "features", status] as const,
  },
  outreach: {
    all: ["outreach"] as const,
    leads: (page: number, filters: object) => [...queryKeys.outreach.all, "leads", page, filters] as const,
  },
  sponsorSubmissions: {
    all: ["sponsor-submissions"] as const,
    list: (page: number, status = "", school = "", search = "") => [...queryKeys.sponsorSubmissions.all, page, status, school, search] as const,
  },
  positionSubmissions: {
    all: ["position-submissions"] as const,
    list: (page: number, status?: string, school = "", search = "") => [...queryKeys.positionSubmissions.all, page, status ?? "", school, search] as const,
  },
  posters: {
    all: ["posters"] as const,
    list: (school: string | null | undefined) =>
      [
        ...queryKeys.posters.all,
        "list",
        school ?? "",
      ] as const,
    earnings: (userId: string | null | undefined) =>
      [...queryKeys.posters.all, "earnings", userId ?? ""] as const,
    coverage: (school: string | null | undefined) =>
      [...queryKeys.posters.all, "coverage", school ?? ""] as const,
    payouts: (userId: string | null | undefined) =>
      [...queryKeys.posters.all, "payouts", userId ?? ""] as const,
  },
  posterPayouts: {
    all: ["poster-payouts"] as const,
    admin: () => [...queryKeys.posterPayouts.all, "admin"] as const,
    list: (filters: Record<string, unknown>) =>
      [...queryKeys.posterPayouts.admin(), "list", filters] as const,
    detail: (payoutId: string) =>
      [...queryKeys.posterPayouts.admin(), "detail", payoutId] as const,
  },
  scans: {
    all: ["scans"] as const,
    list: () => [...queryKeys.scans.all, "list"] as const,
    byPoster: (posterId: string) => [...queryKeys.scans.all, "poster", posterId] as const,
  },
  user: {
    all: ["user"] as const,
  },
  previewAccount: (email: string) => ["preview-account", email] as const,
  events: {
    all: ["events"] as const,
    detail: (eventId: number) =>
      [...queryKeys.events.all, "detail", eventId] as const,
    allAttendees: () => [...queryKeys.events.all, "attendees"] as const,
    attendees: (eventId: number) =>
      [...queryKeys.events.allAttendees(), eventId] as const,
    stats: (school: string) =>
      [...queryKeys.events.all, "stats", school] as const,
    sharePicture: (src: string) =>
      [...queryKeys.events.all, "share-picture", src] as const,
    lists: () => [...queryKeys.events.all, "list"] as const,
    feeds: () => [...queryKeys.events.all, "feed"] as const,
    bySchool: (school: string) =>
      [...queryKeys.events.feeds(), school] as const,
    preview: (school: string, userId: string) => [...queryKeys.events.all, "preview", school, userId] as const,
    past: (school: string, query: object, startUtc: string | null) =>
      [...queryKeys.events.all, "past", school, query, startUtc] as const,
    byClub: (clubId: number, school: string) =>
      [
        ...queryKeys.events.lists(),
        "by-club",
        clubId,
        school,
      ] as const,
    byIds: (ids: readonly number[]) =>
      [...queryKeys.events.lists(), "by-ids", ...ids] as const,
  },
  campusWorlds: {
    /** A school's 3D campus map: a static, content-hashed file that never changes under its URL. */
    world: (school: string) => ["campus-worlds", school] as const,
    /** The same campus as a small picture, a file of its own kept the same way. */
    picture: (school: string) => ["campus-worlds", school, "picture"] as const,
  },
  goingEvents: {
    all: ["going-events"] as const,
    byUser: (userId: string) => [...queryKeys.goingEvents.all, userId] as const,
  },
  savedEvents: {
    all: ["saved-events"] as const,
    byUser: (userId: string) => [...queryKeys.savedEvents.all, userId] as const,
  },
  eventChats: {
    all: ["event-chats"] as const,
    /** By account too: each reads it in their own way (their messages, whom they blocked). */
    chat: (eventId: number, userId: string) => [...queryKeys.eventChats.all, eventId, userId] as const,
  },
  premium: {
    all: ["premium"] as const,
    offer: (userId: string) => [...queryKeys.premium.all, "offer", userId] as const,
    /** By `access` too: joining unlocks the list, so what was read before it is another list. */
    list: (kind: "events" | "positions", access: string, filters: object) => [...queryKeys.premium.all, kind, access, filters] as const,
    billing: () => [...queryKeys.premium.all, "billing"] as const,
    apiKeys: () => [...queryKeys.premium.all, "api-keys"] as const,
    dataSample: () => [...queryKeys.premium.all, "data-sample"] as const,
  },
  mySubmissions: {
    all: ["my-submissions"] as const,
    byUser: (userId: string) => [...queryKeys.mySubmissions.all, userId] as const,
  },
  savedPositions: {
    all: ["saved-positions"] as const,
    byUser: (userId: string) => [...queryKeys.savedPositions.all, userId] as const,
  },
  notifications: {
    all: ["notifications"] as const,
    inbox: (userId: string) => [...queryKeys.notifications.all, userId] as const,
  },
  tickets: {
    all: ["tickets"] as const,
    event: (eventId: number) => [...queryKeys.tickets.all, "event", eventId] as const,
    desk: (eventId: number) => [...queryKeys.tickets.all, "desk", eventId] as const,
    mine: (userId: string | null) => [...queryKeys.tickets.all, "mine", userId ?? ""] as const,
    ticket: (code: string) => [...queryKeys.tickets.all, "ticket", code] as const,
    order: (orderId: string) => [...queryKeys.tickets.all, "order", orderId] as const,
  },
  clubTicketing: {
    all: ["club-ticketing"] as const,
    payouts: (clubId: number) => [...queryKeys.clubTicketing.all, "payouts", clubId] as const,
    sales: (clubId: number) => [...queryKeys.clubTicketing.all, "sales", clubId] as const,
  },
  notificationPreferences: {
    all: ["notification-preferences"] as const,
    byUser: (userId: string) =>
      [...queryKeys.notificationPreferences.all, userId] as const,
  },
  instagramPublishing: {
    all: ["instagram-publishing"] as const,
    batches: () => [...queryKeys.instagramPublishing.all, "batches"] as const,
    batchPage: (page: number, pageSize: number) =>
      [...queryKeys.instagramPublishing.batches(), page, pageSize] as const,
    batch: (batchId: string) =>
      [...queryKeys.instagramPublishing.all, "batch", batchId] as const,
    songs: () => [...queryKeys.instagramPublishing.all, "songs"] as const,
    accounts: () => [...queryKeys.instagramPublishing.all, "accounts"] as const,
    followCandidates: () => [...queryKeys.instagramPublishing.all, "follow-candidates"] as const,
    followCandidatePage: (school: string, status: string, days: number | null, page: number) =>
      [...queryKeys.instagramPublishing.followCandidates(), school, status, days, page] as const,
    automatedFollows: () => [...queryKeys.instagramPublishing.all, "automated-follows"] as const,
    automatedFollowPage: (school: string, day: string, page: number) =>
      [...queryKeys.instagramPublishing.automatedFollows(), "follows", school, day, page] as const,
    followedAccountEventPage: (school: string, day: string, page: number) =>
      [...queryKeys.instagramPublishing.automatedFollows(), "events", school, day, page] as const,
  },
  automateLogs: {
    all: ["automateLogs"] as const,
    list: (senderId?: string) => [...queryKeys.automateLogs.all, "list", senderId] as const,
  },
} as const;
