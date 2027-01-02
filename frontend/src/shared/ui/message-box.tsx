import type { KeyboardEvent, Ref } from "react"
import { ArrowUp } from "lucide-react"

import { cn } from "@/shared/lib/utils"
import { Button, OUTLINE_CONTROL_STYLES } from "@/shared/ui/button"

/** One text metric for the words and for the hidden copy that measures them. 16px on a phone, where a smaller field makes the page zoom in. */
const TEXT_CLASS = "px-3 py-2 text-base/6 whitespace-pre-wrap wrap-anywhere md:py-2.5 md:text-sm/5"

interface MessageBoxProps {
  value: string
  onChange: (value: string) => void
  onSend: () => void
  /** Whether what it holds can go now; it takes words either way. */
  canSend: boolean
  /** Its placeholder and its name. */
  label: string
  sendLabel: string
  maxLength?: number
  textRef?: Ref<HTMLTextAreaElement>
}

/**
 * Where a chat's messages are written: a box that grows with its text, up to
 * six lines, with the round send button inside. Enter sends, as in any chat;
 * Shift+Enter starts a line.
 */
function MessageBox({ value, onChange, onSend, canSend, label, sendLabel, maxLength, textRef }: MessageBoxProps) {
  const sendOnEnter = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // An Enter that ends an IME word only ends it; Safari marks that one by its key code alone.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    if (canSend) onSend()
  }

  return (
    <div
      data-slot="message-box"
      data-elevation="control"
      className={cn(OUTLINE_CONTROL_STYLES, "flex items-end rounded-3xl p-1 transition-colors focus-within:border-ring")}
    >
      <div className="relative min-w-0 flex-1">
        {/* The box is as tall as this copy of its text. */}
        <div aria-hidden="true" className={cn(TEXT_CLASS, "invisible max-h-38 overflow-hidden md:max-h-32.5")}>
          {`${value}\u200b`}
        </div>
        <textarea
          ref={textRef}
          rows={1}
          value={value}
          // Words run the way their own script does; the empty box runs with the page.
          dir={value ? "auto" : undefined}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={sendOnEnter}
          maxLength={maxLength}
          enterKeyHint="send"
          placeholder={label}
          aria-label={label}
          className={cn(TEXT_CLASS, "absolute inset-0 size-full resize-none bg-transparent outline-none placeholder:truncate placeholder:text-muted-foreground")}
        />
      </div>
      <Button
        size="icon-round"
        disabled={!canSend}
        aria-label={sendLabel}
        // A press would take the focus from the words; kept there, the next message can be typed at once.
        // Canceling the press leaves only the click to send with.
        activation="click"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onSend}
      >
        <ArrowUp className="size-5" />
      </Button>
    </div>
  )
}

export { MessageBox }
