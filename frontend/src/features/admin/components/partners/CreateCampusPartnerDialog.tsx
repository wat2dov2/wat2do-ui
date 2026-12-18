import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { CampusPartnerCreate, CampusPartnerKind } from "@/features/admin/api/admin.api";
import { CAMPUS_PARTNER_KINDS } from "@/features/admin/lib/campusPartners";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { LoadingButton } from "@/shared/ui/loading-button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";

interface CreateCampusPartnerDialogProps {
  isOpen: boolean;
  isCreating: boolean;
  onClose: () => void;
  onCreate: (partner: CampusPartnerCreate) => void;
}

const EMPTY: CampusPartnerCreate = { school: "", name: "", kind: "clubs_office" };

/** Adds a school's campus partner: its school, its name (which gives its page's address) and its kind. */
export function CreateCampusPartnerDialog({ isOpen, isCreating, onClose, onCreate }: CreateCampusPartnerDialogProps) {
  const { t } = useTranslation();
  const { schools } = useSchoolDirectory();
  const [partner, setPartner] = useState<CampusPartnerCreate>(EMPTY);
  const ready = Boolean(partner.school) && partner.name.trim().length >= 2;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) { setPartner(EMPTY); onClose(); } }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("admin.campusPartners.createTitle")}</DialogTitle>
          <DialogDescription>{t("admin.campusPartners.createDescription")}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) onCreate({ ...partner, name: partner.name.trim() });
          }}
        >
          <FieldGroup className="py-2">
            <Field>
              <FieldLabel htmlFor="partner-school">{t("schools.school")}</FieldLabel>
              <Select value={partner.school} onValueChange={(school) => setPartner((current) => ({ ...current, school }))}>
                <SelectTrigger id="partner-school"><SelectValue placeholder={t("admin.campusPartners.chooseSchool")} /></SelectTrigger>
                <SelectContent>
                  {schools.map((school) => <SelectItem key={school.slug} value={school.slug}>{school.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="partner-name">{t("admin.campusPartners.name")}</FieldLabel>
              <Input
                id="partner-name"
                value={partner.name}
                maxLength={80}
                placeholder={t("admin.campusPartners.namePlaceholder")}
                onChange={(event) => setPartner((current) => ({ ...current, name: event.target.value }))}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="partner-kind">{t("admin.campusPartners.kind")}</FieldLabel>
              <Select value={partner.kind} onValueChange={(kind) => setPartner((current) => ({ ...current, kind: kind as CampusPartnerKind }))}>
                <SelectTrigger id="partner-kind"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CAMPUS_PARTNER_KINDS.map((kind) => <SelectItem key={kind} value={kind}>{t(`admin.campusPartners.kinds.${kind}`)}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
            <DialogFooter className="pt-4 gap-2 flex justify-end">
              <Button type="button" variant="outline" onClick={onClose} disabled={isCreating}>{t("common.cancel")}</Button>
              <LoadingButton type="submit" disabled={!ready} isLoading={isCreating} loadingText={t("common.pleaseWait")}>
                {t("admin.campusPartners.add")}
              </LoadingButton>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
