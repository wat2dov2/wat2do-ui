import { useTranslation } from "react-i18next";
import { AlertTriangle, BellOff, ExternalLink, Link as LinkIcon, ShieldAlert, ShieldCheck, ShieldQuestion } from "lucide-react";
import {
  accountStatusState,
  CARD_POST_COUNT,
  engagement,
  followerChange,
  followerTrend,
  needsAttention,
  notificationsQuiet,
  postingTrends,
  restrictedAreas,
  type SocialAccount,
} from "@/features/admin/lib/socialAccounts";
import { SocialPostTile } from "@/features/admin/components/social/SocialPostTile";
import { SocialTrendChart } from "@/features/admin/components/social/SocialTrendChart";
import { FormGrid, Stack } from "@/shared/layout";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { LazyImage } from "@/shared/ui/lazy-image";
import { Link } from "@/shared/ui/link";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { formatRelativeTimeCompact } from "@/shared/utils/relativeTime";

/** One account card: who it is, its bio and link, charts of how it is growing, and its newest posts side by side. */
export function SocialAccountRow({ account, readAt }: { account: SocialAccount; readAt: number }) {
  const { t, i18n } = useTranslation();
  const { getSchoolName } = useSchoolDirectory();
  const number = (value: number) => value.toLocaleString(i18n.language, { maximumFractionDigits: 1 });
  const change = followerChange(account);
  const { likes, rate } = engagement(account);
  const latest = account.posts[0];

  const { posts: activity, likes: likesTrend } = postingTrends(account.posts, readAt);
  const charts = [
    {
      title: t("admin.socialAccounts.followersChart"),
      value: account.followers_count === null ? "-" : number(account.followers_count),
      // captured_on is a calendar day; read it at noon so no time zone moves it.
      detail: change === null ? null : t("admin.socialAccounts.change", {
        value: `${change.value > 0 ? "+" : ""}${number(change.value)}`,
        date: new Date(`${change.since}T12:00:00`).toLocaleDateString(i18n.language, { month: "short", day: "numeric" }),
      }),
      trend: followerTrend(account),
    },
    {
      title: t("admin.socialAccounts.summary.averageLikes"),
      value: likes === null ? "-" : number(likes),
      detail: rate === null ? null : t("admin.socialAccounts.rate", { value: (rate * 100).toLocaleString(i18n.language, { maximumFractionDigits: 1 }) }),
      trend: likesTrend,
    },
    {
      title: t("admin.socialAccounts.summary.postsPerDay"),
      value: number(activity.at(-1)?.value ?? 0),
      detail: latest ? t("admin.socialAccounts.lastPost", { time: formatRelativeTimeCompact(latest.posted_at, t) }) : null,
      trend: activity,
    },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Stack direction="horizontal" gap={3} align="center">
            <LazyImage src={account.profile_picture_url} alt="" width={40} height={40} className="size-10 shrink-0 rounded-full border border-border" />
            <Stack gap={1}>
              <span>@{account.username}</span>
              <CardDescription>{getSchoolName(account.account_key)}</CardDescription>
            </Stack>
          </Stack>
        </CardTitle>
        {/* Below the title, outside its tight line height: the header's description row. */}
        <Stack direction="horizontal" gap={2} wrap>
          <AccountStatusBadge account={account} readAt={readAt} />
          {notificationsQuiet(account, readAt) ? (
            <Badge variant="warning">
              <BellOff aria-hidden />
              {account.last_notification_at
                ? t("admin.socialAccounts.lastNotification", { time: formatRelativeTimeCompact(account.last_notification_at, t) })
                : t("admin.socialAccounts.noNotifications")}
            </Badge>
          ) : null}
        </Stack>
        <CardAction>
          <Stack direction="horizontal" gap={2} align="center">
            {needsAttention(account, readAt) ? (
              <Badge variant={account.requires_reauthorization ? "destructive" : "warning"}>
                <AlertTriangle aria-hidden />
                {account.requires_reauthorization
                  ? t("admin.socialAccounts.reconnect")
                  : t("admin.socialAccounts.tokenExpires", { date: new Date(account.token_expires_at).toLocaleDateString(i18n.language) })}
              </Badge>
            ) : null}
            <Button asChild variant="outline" size="icon-sm" aria-label={t("admin.socialAccounts.openProfile")}>
              <a href={`https://www.instagram.com/${account.username}/`} target="_blank" rel="noopener noreferrer"><ExternalLink /></a>
            </Button>
          </Stack>
        </CardAction>
      </CardHeader>
      <CardContent>
        <Stack gap={3}>
          {account.biography || account.website ? (
            <Stack gap={1}>
              {account.biography ? <p className="whitespace-pre-wrap break-words text-sm">{account.biography}</p> : null}
              {account.website ? (
                <Link href={account.website} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-1 text-sm font-semibold">
                  <LinkIcon className="size-3.5 shrink-0" aria-hidden />
                  <span className="truncate">{account.website.replace(/^https?:\/\//, "").replace(/\/$/, "")}</span>
                </Link>
              ) : null}
            </Stack>
          ) : null}
          {charts.map(chart => <SocialTrendChart key={chart.title} {...chart} />)}
        {account.posts.length ? (
          <FormGrid columns={3} collapse={false} className="gap-3">
            {account.posts.slice(0, CARD_POST_COUNT).map(post => <SocialPostTile key={post.media_id} post={post} />)}
          </FormGrid>
        ) : (
          <p className="text-sm text-muted-foreground">
            {account.captured_at ? t("admin.socialAccounts.noPosts") : t("admin.socialAccounts.notRead")}
          </p>
        )}
        </Stack>
      </CardContent>
    </Card>
  );
}

/** What the account's Account Status screen showed at its newest daily sitting: clear, restricted (and where), unclear, or too old to go by. */
function AccountStatusBadge({ account, readAt }: { account: SocialAccount; readAt: number }) {
  const { t } = useTranslation();
  const state = accountStatusState(account, readAt);
  const checked = account.account_status ? formatRelativeTimeCompact(account.account_status.checked_at, t) : "";
  if (state === null) {
    return <Badge variant="muted"><ShieldQuestion aria-hidden />{t("admin.socialAccounts.accountStatus.notRead")}</Badge>;
  }
  if (state === "restricted") {
    return (
      <Badge variant="destructive" title={account.account_status?.headline}>
        <ShieldAlert aria-hidden />
        {t("admin.socialAccounts.accountStatus.restricted", { areas: restrictedAreas(account).join(", ") })}
      </Badge>
    );
  }
  if (state === "clear") {
    return <Badge variant="success"><ShieldCheck aria-hidden />{t("admin.socialAccounts.accountStatus.clear", { time: checked })}</Badge>;
  }
  return (
    <Badge variant="warning" title={account.account_status?.headline}>
      <ShieldQuestion aria-hidden />
      {state === "stale"
        ? t("admin.socialAccounts.accountStatus.stale", { time: checked })
        : t("admin.socialAccounts.accountStatus.unknown", { time: checked })}
    </Badge>
  );
}
