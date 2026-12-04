export interface ServerTimingEntry {
  name: string;
  description: string;
  durationMs: number;
}

export async function timeServerStep<T>(
  timings: ServerTimingEntry[] | undefined,
  name: string,
  description: string,
  promise: Promise<T>,
): Promise<T> {
  if (timings === undefined) return promise;

  const start = performance.now();
  try {
    return await promise;
  } finally {
    timings.push({
      name,
      description,
      durationMs: performance.now() - start,
    });
  }
}

export function formatServerTimingHeader(
  timings: ReadonlyArray<ServerTimingEntry>,
): string {
  return timings
    .map(
      (timing: ServerTimingEntry) =>
        `${timing.name};dur=${timing.durationMs.toFixed(2)};desc="${escapeServerTimingDescription(timing.description)}"`,
    )
    .join(", ");
}

export function serverTimingHeaders(
  timings: ReadonlyArray<ServerTimingEntry>,
): Record<string, string> {
  const header: string = formatServerTimingHeader(timings);
  return header.length === 0 ? {} : { "Server-Timing": header };
}

export function privateNoStoreHeaders(
  loaderHeaders: Headers,
): Record<string, string> {
  const routeHeaders: Record<string, string> = {
    "Cache-Control": "private, no-store",
  };
  const serverTiming: string | null = loaderHeaders.get("Server-Timing");
  if (serverTiming !== null) routeHeaders["Server-Timing"] = serverTiming;
  return routeHeaders;
}

function escapeServerTimingDescription(description: string): string {
  return description.replace(/["\\]/g, "");
}
