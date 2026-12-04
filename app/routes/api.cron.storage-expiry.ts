import type { Route } from "./+types/api.cron.storage-expiry";
import { getCronSecret } from "~/lib/cron/cron-env.server";
import { getDatabase } from "~/lib/db/client.server";
import { createBlobGateway } from "~/lib/storage/blob.server";
import { getBlobOidcCredentials } from "~/lib/storage/storage-env.server";
import { runExpiredUploadSweep } from "~/lib/storage/upload-expiry.server";

import { handleStorageExpiryCron } from "./api.cron.storage-expiry.server";

// Parser-visible for the Vercel preset; see rules/route-modules.md.
export const config = { maxDuration: 60 };

export async function loader({ request }: Route.LoaderArgs): Promise<Response> {
  return handleStorageExpiryCron(request, {
    secret: getCronSecret(),
    sweep: () =>
      runExpiredUploadSweep(
        getDatabase(),
        createBlobGateway(getBlobOidcCredentials()),
      ),
  });
}
