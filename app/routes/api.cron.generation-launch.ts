import type { Route } from "./+types/api.cron.generation-launch";
import { getCronSecret } from "~/lib/cron/cron-env.server";
import { getDatabase } from "~/lib/db/client.server";
import { generationLaunchOutboxConsumer } from "~/lib/generation/launch-consumer.server";
import { projectGenerationLaunchTerminalFailure } from "~/lib/generation/lifecycle.server";
import { GENERATION_LAUNCH_OUTBOX_WORKLOAD_POLICY } from "~/lib/generation/launch-policy";
import { runOutboxSweep } from "~/lib/outbox/dispatcher.server";

import { handleOutboxDispatchCron } from "./api.cron.outbox-dispatch.server";

export const config = { maxDuration: 60 };

export function loader({ request }: Route.LoaderArgs): Promise<Response> {
  return handleOutboxDispatchCron(request, {
    routeName: "generation-launch",
    secret: getCronSecret(),
    sweep: () => {
      const db = getDatabase();
      return runOutboxSweep(db, {
        ...GENERATION_LAUNCH_OUTBOX_WORKLOAD_POLICY.dispatch,
        consumer: generationLaunchOutboxConsumer(db),
        projectTerminalFailure: projectGenerationLaunchTerminalFailure,
      });
    },
  });
}
