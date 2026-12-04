const MONTHS: readonly string[] = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * An ISO timestamp as `24 Aug 2026, 14:03 UTC`.
 *
 * UTC and hand-formatted rather than `toLocaleString`, because the same text
 * is produced during server rendering and hydration. A locale- or zone-based
 * rendering can disagree between those two environments.
 */
export function formatUtcDateTime(iso: string): string {
  const at = new Date(iso);
  const time: number = at.getTime();
  if (Number.isNaN(time)) return "unknown time";

  const month: string = MONTHS[at.getUTCMonth()] ?? "";
  const day: string = String(at.getUTCDate());
  const year: string = String(at.getUTCFullYear());
  const hours: string = String(at.getUTCHours()).padStart(2, "0");
  const minutes: string = String(at.getUTCMinutes()).padStart(2, "0");
  return `${day} ${month} ${year}, ${hours}:${minutes} UTC`;
}
