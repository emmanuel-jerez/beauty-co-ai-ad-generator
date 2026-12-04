import type { UploadExpirationSummary } from "~/lib/storage/storage.types";

export type StorageExpiryCronResponse =
  | { readonly success: true; readonly data: UploadExpirationSummary }
  | { readonly success: false; readonly error: string };
