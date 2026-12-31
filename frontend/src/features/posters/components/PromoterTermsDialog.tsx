import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { promoterProgram } from "@/shared/config/promoterProgram";
import { DialogBody, Stack } from "@/shared/layout";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { ItemContent, ItemDescription, ItemTitle } from "@/shared/ui/item";
import { ExternalLink } from "lucide-react";
import { formatCents } from "@/shared/utils/currency";
import { formatDayOfMonth } from "@/shared/utils/date";

interface PromoterTermsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAccept?: () => void;
}

const TERMS_SECTIONS = [
  "eligibility",
  "posters",
  "scans",
  "payments",
  "disputes",
  "conduct",
  "privacy",
  "changes",
] as const;

export function PromoterTermsDialog({
  open,
  onOpenChange,
  onAccept,
}: PromoterTermsDialogProps) {
  const { t, i18n } = useTranslation();
  const bodyRef = useRef<HTMLDivElement>(null);
  const [hasReachedEnd, setHasReachedEnd] = useState(false);

  const updateScrollGate = () => {
    const body = bodyRef.current;
    if (!body) {
      return;
    }
    setHasReachedEnd(
      body.scrollHeight - body.scrollTop - body.clientHeight <= 1,
    );
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setHasReachedEnd(false);
    }
    onOpenChange(nextOpen);
  };

  const termsValues = {
    seconds: promoterProgram.landingConfirmationSeconds,
    rate: formatCents(promoterProgram.rateCents, "cad", i18n.language),
    payoutDay: formatDayOfMonth(promoterProgram.payoutDayOfMonth, i18n.language),
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        size="lg"
        data-testid="promoter-terms-dialog"
        onOpenAutoFocus={() => {
          setHasReachedEnd(false);
          window.requestAnimationFrame(() => {
            if (bodyRef.current) {
              bodyRef.current.scrollTop = 0;
            }
            updateScrollGate();
          });
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("posters.terms.title")}</DialogTitle>
          <DialogDescription>
            {t("posters.terms.description")}
          </DialogDescription>
        </DialogHeader>

        <DialogBody
          ref={bodyRef}
          onScroll={updateScrollGate}
          data-testid="promoter-terms-body"
        >
          <Stack gap={5}>
            {TERMS_SECTIONS.map((section) => (
              <ItemContent key={section}>
                <ItemTitle>{t(`posters.terms.${section}.title`)}</ItemTitle>
                <ItemDescription length="full">
                  {t(`posters.terms.${section}.body`, termsValues)}
                </ItemDescription>
                {section === "disputes" && (
                  <Button asChild variant="outline" size="sm" className="mt-2 w-fit">
                    <a
                      href={promoterProgram.discordInviteUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <ExternalLink />
                      {t("posters.terms.disputes.contact")}
                    </a>
                  </Button>
                )}
              </ItemContent>
            ))}
          </Stack>
        </DialogBody>

        <DialogFooter className="sm:items-center">
          {onAccept ? (
            <>
              <Button
                type="button"
                disabled={!hasReachedEnd}
                onClick={() => {
                  onAccept();
                  handleOpenChange(false);
                }}
                data-testid="promoter-terms-accept"
              >
                {t("posters.terms.accept")}
              </Button>
              {/* Above the button on a phone (the footer stacks in reverse), before it on wider screens. */}
              {!hasReachedEnd && (
                <DialogDescription className="text-center sm:order-first sm:me-auto sm:text-start">
                  {t("posters.terms.scrollToAccept")}
                </DialogDescription>
              )}
            </>
          ) : (
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t("common.close")}
              </Button>
            </DialogClose>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
