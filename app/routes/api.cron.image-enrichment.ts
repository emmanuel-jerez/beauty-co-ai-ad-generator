import type { Route } from "./+types/api.cron.image-enrichment";
import { getCronSecret } from "~/lib/cron/cron-env.server";
import { getDatabase, type Database } from "~/lib/db/client.server";
import { runOutboxSweep } from "~/lib/outbox/dispatcher.server";
import { createImageRepresentationDao } from "~/lib/openai/image-representation.server";

import { handleOutboxDispatchCron } from "./api.cron.outbox-dispatch.server";
import { runImageEnrichmentSweep } from "./api.cron.image-enrichment.server";

/**
 * Reconcile every eligible pre-MR-06B approval, then dispatch only image
 * enrichment events. The separate route is MR-06A's compatibility contract:
 * OpenAI latency cannot consume sandbox-processing claims or runtime budget.
 */

// Vercel parses this object literal without evaluating the module.
export const config = { maxDuration: 300 };

export async function loader({ request }: Route.LoaderArgs): Promise<Response> {
  return handleOutboxDispatchCron(request, {
    routeName: "image-enrichment",
    secret: getCronSecret(),
    sweep: async () => {
      const database: Database = getDatabase();
      const representations = createImageRepresentationDao(database);
      return runImageEnrichmentSweep({
        representations,
        sweep: (workload) => runOutboxSweep(database, workload),
      });
    },
  });
}
