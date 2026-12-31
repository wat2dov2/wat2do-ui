import type { ReactNode } from "react";
import { AuthCard } from "@/features/auth/components/AuthCard";
import { AuthHeroPanel } from "@/features/auth/components/AuthHeroPanel";
import type { PageHeaderBack } from "@/shared/layout";

interface AuthPageLayoutProps {
  heading: string;
  description: string;
  back?: PageHeaderBack;
  children?: ReactNode;
}

export function AuthPageLayout({
  heading,
  description,
  back,
  children,
}: AuthPageLayoutProps) {
  return (
    // On a phone the card starts at the top and the page scrolls further while the
    // cookie box is up, so the box never keeps anyone from the button.
    <main className="min-h-screen max-sm:in-[body:has([data-slot=cookie-choice])]:pb-40">
      <div className="min-h-screen flex">
        <section className="w-full lg:w-[52%] px-6 py-10 flex justify-center items-start sm:items-center">
          <AuthCard heading={heading} description={description} back={back}>
            {children}
          </AuthCard>
        </section>

        <AuthHeroPanel />
      </div>
    </main>
  );
}
