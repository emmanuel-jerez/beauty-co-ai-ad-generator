const BYTES_PER_UNIT = 1024;

/**
 * Binary units, because every ceiling in this repository is one. The storage
 * policy's default is 25 × 1024 × 1024 bytes, and calling that "26.2 MB" would
 * be arithmetically defensible and useless to the person comparing it with the
 * number in the deployment's configuration.
 */
const UNITS: readonly string[] = ["bytes", "KiB", "MiB", "GiB"];

/**
 * A byte count as a short, locale-independent string.
 *
 * Locale-independent on purpose: this renders on the server and again in the
 * browser, and a number formatted from the visitor's locale in one place and
 * the server's in the other is a hydration mismatch on a page that only wanted
 * to say how big a file is.
 */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "unknown size";

  let value: number = bytes;
  let unitIndex = 0;
  while (value >= BYTES_PER_UNIT && unitIndex < UNITS.length - 1) {
    value /= BYTES_PER_UNIT;
    unitIndex += 1;
  }

  const unit: string = UNITS[unitIndex] ?? "bytes";
  // Whole bytes stay whole; everything else gets one decimal, and a trailing
  // `.0` is dropped so a round ceiling reads as "25 MiB".
  const rounded: number = unitIndex === 0 ? value : Math.round(value * 10) / 10;
  return `${String(rounded)} ${unit}`;
}
