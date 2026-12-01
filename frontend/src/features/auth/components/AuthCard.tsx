import type { ReactNode } from "react";
import { Card, CardContent } from "@/shared/ui/card";
import { PageHeader, type PageHeaderBack } from "@/shared/layout";
import { ShineBorder } from "@/registry/magicui/shine-border";

interface AuthCardProps {
  heading: string;
  description: string;
  back?: PageHeaderBack;
  /** Shown above the heading, such as the sign-up prompt's posters and counts. */
  media?: ReactNode;
  children?: ReactNode;
}

/**
 * The sign-in card: the login page shows it beside its preview, and the
 * sign-in dialog and the sign-up prompt show the same card over a page.
 */
export function AuthCard({ heading, description, back, media, children }: AuthCardProps) {
  return (
    <Card className="relative w-full max-w-[440px] overflow-hidden gap-0">
      <ShineBorder shineColor="var(--primary)" />
      <CardContent className="space-y-6 p-8">
        {back ? <PageHeader back={back} /> : null}
        {media}

        <div className="space-y-2">
          <h1 className="font-sans font-semibold text-[28px] text-foreground leading-tight text-balance">
            {heading}
          </h1>
          <p className="text-sm text-muted-foreground leading-relaxed">
            {description}
          </p>
        </div>

        {children}
      </CardContent>
    </Card>
  );
}
