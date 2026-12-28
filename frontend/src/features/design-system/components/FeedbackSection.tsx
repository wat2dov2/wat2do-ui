import { Section, Stack } from "@/shared/layout";
import { EmptyState, LoadFailureNotice } from "@/shared/feedback";
import { LoadingPage } from "@/shared/ui/loading-page";
import { Button } from "@/shared/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/shared/ui/alert";
import { Search } from "lucide-react";
import { ShowcaseBlock } from "./ShowcaseBlock";

export function FeedbackSection() {
  return (
    <Section
      id="feedback"
      title="Feedback"
      description="Empty and loading states for sections and pages."
    >
      <Stack gap={6}>
        <ShowcaseBlock label="Alert">
          <div className="grid gap-3">
            <Alert variant="info">
              <Search />
              <AlertTitle>Heads up</AlertTitle>
              <AlertDescription>
                This informational alert uses semantic design-system tokens.
              </AlertDescription>
            </Alert>
            <Alert variant="success">
              <Search />
              <AlertTitle>All set</AlertTitle>
              <AlertDescription>Your changes were saved successfully.</AlertDescription>
            </Alert>
            <Alert variant="warning">
              <Search />
              <AlertTitle>Action needed</AlertTitle>
              <AlertDescription>Review this item before continuing.</AlertDescription>
            </Alert>
          </div>
        </ShowcaseBlock>

        <ShowcaseBlock label="LoadFailureNotice">
          {/* Positioned like the loading placeholder it lies over. */}
          <div className="relative">
            <LoadingPage variant="cards" />
            <LoadFailureNotice message="Failed to load events. Please try again." onRetry={() => {}} retrying={false} />
          </div>
        </ShowcaseBlock>

        <ShowcaseBlock label="EmptyState, a page or list with nothing in it">
          <EmptyState
            variant="page"
            title="No events found"
            description="Try adjusting your filters or check back later for new campus events."
            action={<Button variant="outline">Clear all filters</Button>}
          />
        </ShowcaseBlock>

        <ShowcaseBlock label="EmptyState, a small panel">
          <EmptyState icon={<Search />} title="No scans yet" description="Scans of this poster show up here." />
        </ShowcaseBlock>

        {(["content", "cards", "table", "form", "detail", "dashboard", "list", "sections", "rows", "upload", "panel"] as const).map((variant) => (
          <ShowcaseBlock key={variant} label={`Loading skeleton: ${variant}`}>
            <LoadingPage variant={variant} />
          </ShowcaseBlock>
        ))}
      </Stack>
    </Section>
  );
}
