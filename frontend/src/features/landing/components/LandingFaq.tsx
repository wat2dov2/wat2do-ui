"use client";

import { useTranslation } from "react-i18next";
import { LandingHeading } from "@/features/landing/components/LandingSection";
import { QuestionCards } from "@/features/landing/components/QuestionCards";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";

const QUESTIONS = ["free", "clubs", "speed", "submit", "schools"] as const;

/** The questions beside their heading, which stays in view while the answers scroll. */
export function LandingFaq() {
  const { t } = useTranslation();
  const { schools } = useSchoolDirectory();

  return (
    <section className="grid gap-12 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-24">
      <div className="lg:sticky lg:top-28 lg:self-start">
        <LandingHeading title={t("landing.faq.title")} />
      </div>
      <QuestionCards
        questions={QUESTIONS.map((key) => ({
          question: t(`landing.faq.items.${key}.question`),
          answer: t(`landing.faq.items.${key}.answer`, { count: schools.length }),
        }))}
      />
    </section>
  );
}
