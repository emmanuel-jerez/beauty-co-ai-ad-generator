import type { PreparedBlobUpload } from "~/schemas/storage";

export type PrepareBlobUploadResponse =
  | { readonly success: true; readonly data: PreparedBlobUpload }
  | { readonly success: false; readonly error: string };
