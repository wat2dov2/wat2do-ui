import NextLink from "next/link";
import { useTranslation } from "react-i18next";
import { usePremiumOffer } from "@/features/premium/hooks/usePremium";
import { ROUTES } from "@/shared/constants/routes";
import { Button } from "@/shared/ui/button";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/shared/ui/item";

/** On the events page while it shows networking events: there are more of them than this campus has. */
export function CareerPointer() {
  const { t, i18n } = useTranslation();
  const { offer } = usePremiumOffer();
  if (!offer) return null;
  return (
    <Item variant="card" data-slot="career-pointer" className="bg-surface">
      <ItemContent>
        <ItemTitle className="text-base">{t("premium.pointer.title")}</ItemTitle>
        <ItemDescription length="full">
          {t("premium.pointer.text", {
            events: offer.counts.events.toLocaleString(i18n.language),
            schools: offer.schools.toLocaleString(i18n.language),
          })}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button asChild variant="outline">
          <NextLink href={ROUTES.PREMIUM}>{t("premium.pointer.action")}</NextLink>
        </Button>
      </ItemActions>
    </Item>
  );
}
