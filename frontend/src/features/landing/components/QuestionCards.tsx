import { LandingCard, LandingCardCopy } from "@/features/landing/components/LandingCard";
import { Stack } from "@/shared/layout";

/** Questions with their answers, each on its own card. */
export function QuestionCards({ questions }: { questions: { question: string; answer: string }[] }) {
  return (
    <Stack gap={3}>
      {questions.map(({ question, answer }) => (
        <LandingCard key={question}>
          <LandingCardCopy title={question} description={answer} />
        </LandingCard>
      ))}
    </Stack>
  );
}
