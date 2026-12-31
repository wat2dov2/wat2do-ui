import { useState } from "react";
import { Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { CodeBlock } from "@/features/premium/components/CodeBlock";
import { useCreateApiKey, useDeleteApiKey, usePremiumApiKeys } from "@/features/premium/hooks/usePremium";
import { formatBillingDate } from "@/features/premium/lib/premiumFormat";
import type { ApiPremiumApiKey } from "@/shared/generated";
import { Stack } from "@/shared/layout";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { CopyButton } from "@/shared/ui/copy-button";
import { LoadingButton } from "@/shared/ui/loading-button";
import { SettingsCard } from "@/shared/ui/settings-card";
import { Skeleton } from "@/shared/ui/skeleton";

function KeyRow({ apiKey, monthlyLimit, onDeleted }: { apiKey: ApiPremiumApiKey; monthlyLimit: number; onDeleted: () => void }) {
  const { t, i18n } = useTranslation();
  const [asking, setAsking] = useState(false);
  const remove = useDeleteApiKey();
  const number = (value: number) => value.toLocaleString(i18n.language);
  return (
    <li className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-foreground">{t("premium.keys.ending", { last4: apiKey.last4 })}</p>
        <p className="mt-0.5 text-sm text-pretty text-muted-foreground">
          {t("premium.keys.details", {
            date: formatBillingDate(apiKey.created_at, i18n.language),
            used: number(apiKey.requests_this_month),
            limit: number(monthlyLimit),
          })}
        </p>
      </div>
      <Button variant="outline" size="icon-sm" aria-label={t("premium.keys.delete", { last4: apiKey.last4 })} onClick={() => setAsking(true)}>
        <Trash2 />
      </Button>
      <ConfirmDialog
        isOpen={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => remove.mutate(apiKey.id, { onSuccess: onDeleted, onError: () => setAsking(false) })}
        title={t("premium.keys.deleteTitle")}
        description={t("premium.keys.deleteText", { last4: apiKey.last4 })}
        isLoading={remove.isPending}
      />
    </li>
  );
}

/** The company plan's keys with this month's use. A new key is shown whole once, until the tab is left. */
export function ApiKeys({ monthlyLimit }: { monthlyLimit: number }) {
  const { t } = useTranslation();
  const keys = usePremiumApiKeys();
  const create = useCreateApiKey();
  const created = create.data;

  return (
    <SettingsCard busy={keys.isPending}>
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-lg font-semibold text-foreground">{t("premium.keys.title")}</h2>
        <LoadingButton variant="outline" isLoading={create.isPending} disabled={!keys.data} onClick={() => create.mutate()}>
          {t("premium.keys.create")}
        </LoadingButton>
      </div>
      {created ? (
        <Stack gap={3} align="start" role="status">
          <div>
            <p className="font-semibold text-foreground">{t("premium.keys.newTitle")}</p>
            <p className="mt-1 text-sm text-pretty text-muted-foreground">{t("premium.keys.newText")}</p>
          </div>
          <CodeBlock className="w-full">{created.key}</CodeBlock>
          <CopyButton text={created.key} />
        </Stack>
      ) : null}
      {keys.isError && !keys.data ? (
        <LoadingButton variant="outline" className="self-start" isLoading={keys.isRefetching} onClick={() => void keys.refetch()}>
          {t("common.tryAgain")}
        </LoadingButton>
      ) : keys.data?.length === 0 ? (
        <p className="text-muted-foreground">{t("premium.keys.empty")}</p>
      ) : (
        <ul className="flex flex-col gap-4">
          {keys.data?.map((key) => (
            <KeyRow
              key={key.id}
              apiKey={key}
              monthlyLimit={monthlyLimit}
              onDeleted={() => {
                if (created?.id === key.id) create.reset();
              }}
            />
          )) ?? (
            <li>
              <Skeleton className="h-6 w-36" />
              <Skeleton className="mt-1.5 h-4 w-72 max-w-full" />
            </li>
          )}
        </ul>
      )}
    </SettingsCard>
  );
}
