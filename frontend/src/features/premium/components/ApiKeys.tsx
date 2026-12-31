import { useState } from "react";
import { Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { BILLING_PADDING, BillingRow } from "@/features/premium/components/BillingPanel";
import { CodeBlock } from "@/features/premium/components/CodeBlock";
import { useCreateApiKey, useDeleteApiKey, usePremiumApiKeys } from "@/features/premium/hooks/usePremium";
import { formatBillingDate } from "@/features/premium/lib/premiumFormat";
import type { ApiPremiumApiKey } from "@/shared/generated";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { CopyButton } from "@/shared/ui/copy-button";
import { LoadingButton } from "@/shared/ui/loading-button";
import { Skeleton } from "@/shared/ui/skeleton";

function KeyRow({ apiKey, monthlyLimit, onDeleted }: { apiKey: ApiPremiumApiKey; monthlyLimit: number; onDeleted: () => void }) {
  const { t, i18n } = useTranslation();
  const [asking, setAsking] = useState(false);
  const remove = useDeleteApiKey();
  const number = (value: number) => value.toLocaleString(i18n.language);
  return (
    <BillingRow
      action={
        <Button variant="outline" size="icon" aria-label={t("premium.keys.delete", { last4: apiKey.last4 })} onClick={() => setAsking(true)}>
          <Trash2 />
        </Button>
      }
    >
      <p>{t("premium.keys.ending", { last4: apiKey.last4 })}</p>
      <p className="text-pretty text-muted-foreground">
        {t("premium.keys.details", {
          date: formatBillingDate(apiKey.created_at, i18n.language),
          used: number(apiKey.requests_this_month),
          limit: number(monthlyLimit),
        })}
      </p>
      <ConfirmDialog
        isOpen={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => remove.mutate(apiKey.id, { onSuccess: onDeleted, onError: () => setAsking(false) })}
        title={t("premium.keys.deleteTitle")}
        description={t("premium.keys.deleteText", { last4: apiKey.last4 })}
        isLoading={remove.isPending}
      />
    </BillingRow>
  );
}

/** The data plan's keys with this month's use, on lines of its panel. A new key is shown whole once, until the tab is left. */
export function ApiKeys({ monthlyLimit }: { monthlyLimit: number }) {
  const { t } = useTranslation();
  const keys = usePremiumApiKeys();
  const create = useCreateApiKey();
  const created = create.data;
  const failed = keys.isError && !keys.data;

  return (
    <>
      <BillingRow
        label={t("premium.keys.title")}
        action={failed ? (
          <LoadingButton variant="outline" isLoading={keys.isRefetching} onClick={() => void keys.refetch()}>{t("common.tryAgain")}</LoadingButton>
        ) : (
          <LoadingButton variant="outline" isLoading={create.isPending} disabled={!keys.data} onClick={() => create.mutate()}>
            {t("premium.keys.create")}
          </LoadingButton>
        )}
      >
        {keys.data?.length === 0 ? t("premium.keys.empty") : null}
      </BillingRow>
      {created ? (
        <div role="status" className={cn("flex flex-col items-start gap-3 text-sm", BILLING_PADDING)}>
          <div>
            <p className="font-medium text-foreground">{t("premium.keys.newTitle")}</p>
            <p className="text-pretty text-muted-foreground">{t("premium.keys.newText")}</p>
          </div>
          <CodeBlock inset className="w-full">{created.key}</CodeBlock>
          <CopyButton text={created.key} />
        </div>
      ) : null}
      {keys.data?.map((key) => (
        <KeyRow
          key={key.id}
          apiKey={key}
          monthlyLimit={monthlyLimit}
          onDeleted={() => {
            if (created?.id === key.id) create.reset();
          }}
        />
      ))}
      {keys.isPending ? (
        <BillingRow action={<Skeleton className="size-9 rounded-xl" />}>
          <Skeleton className="h-5 w-28" />
          <Skeleton className="mt-1 h-5 w-64 max-w-full" />
        </BillingRow>
      ) : null}
    </>
  );
}
