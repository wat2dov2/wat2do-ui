import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";
import { toast } from "@/shared/hooks/use-toast";
import { adminRemoveClub } from "@/features/admin/api/admin.api";
import { AdminDeleteDialog } from "@/features/admin/components/shared/AdminDeleteDialog";

interface RemoveClubButtonProps {
  clubId: number;
}

/**
 * An admin's "Remove (added by mistake)" for a club its school should never have listed,
 * with a confirmation of what it does: unfollow, take the club and its events off the
 * site, never follow it again.
 */
export function RemoveClubButton({ clubId }: RemoveClubButtonProps) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);

  const remove = async () => {
    setRemoving(true);
    try {
      await adminRemoveClub(clubId);
      setConfirming(false);
    } catch {
      toast({ description: t("admin.removeClubFailed"), variant: "destructive" });
    } finally {
      setRemoving(false);
    }
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={(e) => {
          e.stopPropagation();
          setConfirming(true);
        }}
      >
        {t("admin.removeClub")}
      </Button>
      <AdminDeleteDialog
        isOpen={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={remove}
        title={t("admin.removeClubTitle")}
        description={t("admin.removeClubConfirm")}
        confirmLabel={t("admin.removeClubAction")}
        isLoading={removing}
      />
    </>
  );
}
