import type { Route } from "./+types/api.cron.retrieval-projection";
import { getCronSecret } from "~/lib/cron/cron-env.server";
import { getDatabase, type Database } from "~/lib/db/client.server";
import { runOutboxSweep } from "~/lib/outbox/dispatcher.server";
import { getOpenAIRetrievalConfig } from "~/lib/openai/openai-env.server";
import { createOpenAIRetrievalGateway } from "~/lib/openai/openai-retrieval.server";
import {
  createRetrievalProjectionSynchronizer,
  runRetrievalProjectionReconciliation,
} from "~/lib/openai/retrieval-projection-reconciler.server";
import { createRetrievalProjectionDao } from "~/lib/openai/retrieval-projection.server";

import { handleOutboxDispatchCron } from "./api.cron.outbox-dispatch.server";
import { retrievalProjectionOutboxWorkload } from "./api.cron.retrieval-projection.server";

// Vercel parses this object literal without evaluating the module.
export const config = { maxDuration: 300 };

export async function loader({ request }: Route.LoaderArgs): Promise<Response> {
  return handleOutboxDispatchCron(request, {
    routeName: "retrieval-projection",
    secret: getCronSecret(),
    sweep: async () => {
      const database: Database = getDatabase();
      const retrievalConfig = getOpenAIRetrievalConfig();
      const dao = createRetrievalProjectionDao(database);
      const provider = createOpenAIRetrievalGateway({
        config: retrievalConfig,
      });
      const synchronizer = createRetrievalProjectionSynchronizer({
        dao,
        provider,
        config: retrievalConfig,
      });
      const summary = await runOutboxSweep(
        database,
        retrievalProjectionOutboxWorkload({
          dao,
          synchronizer,
          environment: retrievalConfig.environment,
        }),
      );
      const reconciliation = await runRetrievalProjectionReconciliation({
        dao,
        synchronizer,
        coordinates: retrievalConfig,
      });
      console.info(
        `[retrieval-projection] reconciliation created=${String(reconciliation.created)} markedAbsent=${String(reconciliation.markedAbsent)} synchronized=${String(reconciliation.synchronized)} missing=${String(reconciliation.missing)} excess=${String(reconciliation.excess)} orphanFiles=${String(reconciliation.orphanFiles)}`,
      );
      return summary;
    },
  });
}
