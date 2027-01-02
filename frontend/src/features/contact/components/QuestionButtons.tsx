import { Stack } from "@/shared/layout";
import { Button } from "@/shared/ui/button";

/** Questions to tap instead of typing them: a tap sends one like any message. */
export function QuestionButtons({ questions, onAsk }: { questions: readonly string[]; onAsk: (question: string) => void }) {
  return (
    <Stack direction="horizontal" gap={2} wrap>
      {questions.map((question) => (
        <Button key={question} dir="auto" variant="outline" size="question" onClick={() => onAsk(question)}>{question}</Button>
      ))}
    </Stack>
  );
}
