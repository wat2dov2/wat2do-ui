/** Three quiet dots, one line tall, where words are about to come (motion.css moves them). `label` tells a screen reader who is writing. */
function TypingDots({ label }: { label: string }) {
  return (
    <span data-slot="typing-dots" className="flex h-[1lh] items-center gap-1 text-muted-foreground">
      <span className="sr-only">{label}</span>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
    </span>
  )
}

export { TypingDots }
