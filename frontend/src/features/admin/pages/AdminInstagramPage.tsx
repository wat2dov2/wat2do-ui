import { useState } from "react";
import { useTranslation } from "react-i18next";
import { InstagramCarouselDrawer } from "@/features/admin/components/instagram/InstagramCarouselDrawer";
import { InstagramRunsTable } from "@/features/admin/components/instagram/InstagramRunsTable";
import { InstagramSongsPanel } from "@/features/admin/components/instagram/InstagramSongsPanel";
import { PageShellHeader } from "@/shared/layout/page-shell-header";
import { ROUTES } from "@/shared/constants/routes";
import { useInstagramPublishing } from "@/features/admin/hooks/useInstagramPublishing";
import { nextUndecided } from "@/features/admin/lib/instagramCarousel";
import { DrawerBody, Section, Stack } from "@/shared/layout";
import { getApiErrorMessage } from "@/shared/services/apiClient";
import { Button } from "@/shared/ui/button";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/shared/ui/drawer";
import { LoadingPage } from "@/shared/ui/loading-page";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { toast } from "@/shared/hooks/use-toast";


/** Every school's draft of the day fits on the first page. */
const BATCHES_PER_PAGE = 50;

export function AdminInstagramPage() {
  const { t } = useTranslation();
  const [pageNumber, setPageNumber] = useState(1);
  const [openBatchId, setOpenBatchId] = useState<string | null>(null);
  const {
    page,
    isLoading,
    error,
    retry,
    batch: openBatch,
    isDetailLoading,
    detailError,
    retryDetail,
    prefetchBatch,
    updateBatch,
    publishBatch,
    updatingBatchId,
    publishingBatchId,
  } = useInstagramPublishing(pageNumber, BATCHES_PER_PAGE, openBatchId);
  const batches = page?.items ?? [];
  const selectedBatch = batches.find(batch => batch.id === openBatchId);
  const nextBatch = openBatch ? nextUndecided(batches, openBatch) : undefined;

  return (
    <>
      <Stack gap={6}>
        <PageShellHeader route={ROUTES.ADMIN_INSTAGRAM} />

        <Tabs defaultValue="carousels">
          <Stack gap={6}>
            <TabsList>
              <TabsTrigger value="carousels">
                {t("admin.instagramPublishing.tabs.carousels")}
              </TabsTrigger>
              <TabsTrigger value="songs">
                {t("admin.instagramPublishing.tabs.songs")}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="carousels">
              {error && !page ? (
                <Section variant="surface" className="text-center">
                  <Stack gap={4} align="center">
                    <p className="text-sm text-destructive">
                      {getApiErrorMessage(error, t("admin.instagramPublishing.loadError"))}
                    </p>
                    <Button variant="outline" onClick={() => retry()}>
                      {t("admin.instagramPublishing.retry")}
                    </Button>
                  </Stack>
                </Section>
              ) : !isLoading && batches.length === 0 ? (
                <Section variant="surface" className="text-center">
                  <p className="text-sm text-muted-foreground">
                    {t("admin.instagramPublishing.noBatches")}
                  </p>
                </Section>
              ) : (
                <InstagramRunsTable
                  isLoading={isLoading}
                  batches={batches}
                  total={page?.total ?? 0}
                  onOpenRun={setOpenBatchId}
                  onPrefetchRun={prefetchBatch}
                  pagination={{
                    currentPage: page?.page ?? 1,
                    totalPages: page?.total_pages ?? 1,
                    onPageChange: (nextPage) => {
                      setOpenBatchId(null);
                      setPageNumber(nextPage);
                    },
                  }}
                />
              )}
            </TabsContent>
            <TabsContent value="songs">
              <InstagramSongsPanel />
            </TabsContent>
          </Stack>
        </Tabs>
      </Stack>

      {openBatchId && !openBatch ? (
        <Drawer open onOpenChange={open => { if (!open) setOpenBatchId(null); }}>
          <DrawerContent size="wide">
            <DrawerHeader>
              <Stack gap={1}>
                <DrawerTitle>{selectedBatch?.school ?? t("admin.instagramPublishing.title")}</DrawerTitle>
                <DrawerDescription>{selectedBatch?.local_date ?? t("admin.instagramPublishing.description")}</DrawerDescription>
              </Stack>
            </DrawerHeader>
            <DrawerBody>
              {isDetailLoading || !detailError ? (
                <LoadingPage variant="detail" />
              ) : (
                <Stack gap={4} align="center">
                  <p role="alert">
                    {getApiErrorMessage(detailError, t("admin.instagramPublishing.loadError"))}
                  </p>
                  <Button variant="outline" onClick={() => retryDetail()}>
                    {t("admin.instagramPublishing.retry")}
                  </Button>
                </Stack>
              )}
            </DrawerBody>
          </DrawerContent>
        </Drawer>
      ) : null}

      {openBatch ? (
        <InstagramCarouselDrawer
          key={openBatch.id}
          batch={openBatch}
          isSaving={updatingBatchId === openBatch.id}
          isPublishing={publishingBatchId === openBatch.id}
          onClose={() => setOpenBatchId(null)}
          onNext={nextBatch && (() => setOpenBatchId(nextBatch.id))}
          onSaveDraft={async ({ coverBody, captionIntro, eventIds }) => {
            const saved = await updateBatch({
              id: openBatch.id,
              data: {
                version: openBatch.version,
                cover_body: coverBody,
                caption_intro: captionIntro,
                event_ids: eventIds,
              },
            });
            toast({ title: t("admin.instagramPublishing.saved"), variant: "success" });
            return saved;
          }}
          onPublish={async (version) => {
            await publishBatch({ id: openBatch.id, data: { version } });
            toast({ title: t("admin.instagramPublishing.status.publishing"), variant: "success" });
          }}
        />
      ) : null}
    </>
  );
}
