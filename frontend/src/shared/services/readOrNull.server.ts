/** Reads a published feed, or null with the failure logged when it is unavailable, for a page that renders without it. */
export async function readOrNull<T>(label: string, read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    console.error(`${label} fetch failed:`, error);
    return null;
  }
}
