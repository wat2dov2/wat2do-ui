/**
 * Hands over the server-sent events of a response as they arrive, each the JSON
 * on its one `data:` line. A connection lost on the way ends them, as their
 * last one does: only the caller knows which one it was waiting for.
 */
export async function readServerSentEvents(
  stream: ReadableStream<Uint8Array>,
  onEvent: (event: unknown) => void,
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const chunk = await reader.read().catch((err: unknown) => {
      // Ended by the page itself, as when it closes a chat.
      const closedHere = err instanceof DOMException && err.name === "AbortError";
      if (!closedHere) console.error("An event stream was cut off:", err);
      return { done: true as const, value: undefined };
    });
    if (chunk.done) return;
    text += decoder.decode(chunk.value, { stream: true });
    const events = text.split("\n\n");
    // What follows the last blank line is still on its way.
    text = events.pop() ?? "";
    for (const event of events) {
      if (event.startsWith("data: ")) onEvent(JSON.parse(event.slice("data: ".length)));
    }
  }
}
