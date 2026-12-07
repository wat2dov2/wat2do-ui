import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import { FloatingBar } from "@/shared/ui/floating-bar";
import {
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/shared/ui/item";
import { LoadingButton } from "@/shared/ui/loading-button";

interface SaveBarProps {
  isSaving: boolean;
  onDiscard: () => void;
  onSave: () => void;
}

/** The floating bar an edit form shows while it has unsaved changes: Save or Discard. */
export function SaveBar({ isSaving, onDiscard, onSave }: SaveBarProps) {
  const { t } = useTranslation();
  return (
    <FloatingBar data-testid="save-bar">
      <ItemContent>
        <ItemTitle>{t("forms.unsavedChanges")}</ItemTitle>
        <ItemDescription>{t("forms.unsavedChangesDescription")}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isSaving}
          onClick={onDiscard}
        >
          {t("forms.discard")}
        </Button>
        <LoadingButton
          type="button"
          size="sm"
          isLoading={isSaving}
          onClick={onSave}
        >
          {t("forms.save")}
        </LoadingButton>
      </ItemActions>
    </FloatingBar>
  );
}
