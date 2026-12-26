/** The apps students share to, most used first. */
const SHARE_APPS = ["messages", "whatsapp", "discord", "x", "linkedin", "facebook", "email", "wechat", "line"] as const;
export type ShareApp = (typeof SHARE_APPS)[number];

/** The languages of Japan, Thailand and Taiwan, where LINE is the app for chats. */
const LINE_READER = /^(?:ja|th|zh-(?:TW|Hant))\b/i;

/**
 * The apps this device can share to, most used first. Phones and Macs have a
 * Messages app to open; elsewhere its link does nothing. LINE comes last, and
 * before WeChat for whoever reads a language LINE is used in, since a window
 * may show fewer than all.
 */
export function shareApps(isTouch: boolean, { userAgent, languages }: Pick<Navigator, "userAgent" | "languages">): ShareApp[] {
  const apps = SHARE_APPS.filter((app) => app !== "messages" || isTouch || /Macintosh/.test(userAgent));
  return languages.some((language) => LINE_READER.test(language)) ? [...apps.slice(0, -2), "line", "wechat"] : apps;
}
