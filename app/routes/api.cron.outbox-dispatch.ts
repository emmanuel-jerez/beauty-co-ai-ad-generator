import type { Route } from "./+types/api.cron.outbox-dispatch";
import { getCronSecret } from "~/lib/cron/cron-env.server";
import { getDatabase, type Database } from "~/lib/db/client.server";
import { runOutboxSweep } from "~/lib/outbox/dispatcher.server";
import type { OutboxWorkload } from "~/lib/outbox/outbox.types";
import { createAssetProcessingDao } from "~/lib/processing/asset-processing.server";

import {
  assetProcessingOutboxWorkload,
  handleOutboxDispatchCron,
} from "./api.cron.outbox-dispatch.server";

/**
 * The scheduled asset-processing outbox sweep: recover its events a dead
 * dispatcher was holding, then claim only the event type this deployment can
 * execute.
 *
 * Schedule: every 15 minutes, declared in `vercel.json` and mirrored in
 * `docs/AGENTS.md` (`pnpm agent:check` fails when the two disagree). That
 * Upload completion now attempts one immediate background dispatch. This route
 * remains the durable recovery path: it reclaims abandoned work, retries due
 * events, and drains any burst larger than the callback lane could start.
 *
 * Auth: `Authorization: Bearer $CRON_SECRET`, which Vercel attaches to its own
 * scheduled requests. The route fails closed when the secret is missing or
 * wrong — see `app/lib/cron/cron-auth.server.ts`. This route is registered *outside*
 * the protected layout in `app/routes.ts`, so that bearer check is its only
 * door; `app/routes/public-route-allowlist.test.ts` is what stops a route from
 * joining it there by accident.
 *
 * The consumer starts a Vercel Sandbox, installs an image decoder into it, and
 * decodes an uploaded file — tens of seconds of work. Its claim limit,
 * concurrency, attempt timeout, and immediate-retry policy live together in
 * `api.cron.outbox-dispatch.policy.ts`; the duration and cadence declared by the
 * platform are tested against that same policy. A future workload with a
 * different cost profile gets its own route so neither can starve the other.
 */

// A direct object literal, not `as const` and not a reference to a constant:
// Vercel's build reads this export by parsing the module rather than evaluating
// it, so anything it cannot see literally silently becomes the default runtime
// budget. `scripts/check-vercel-cron-config.mjs` asserts the parser really saw
// it.
//
// 300 seconds: two assets at one attempt each, bounded by the per-asset
// deadline in `processing-policy.ts`, fit inside it with the reconciliation
// query and a margin. `processing-policy.test.ts` reads this literal the same
// way Vercel does and compares it with the workload policy. The budget stays
// comfortably inside the outbox's ten-minute claim timeout, so a merely slow
// sweep still cannot have its rows stolen by the next one.
export const config = { maxDuration: 300 };

export async function loader({ request }: Route.LoaderArgs): Promise<Response> {
  return handleOutboxDispatchCron(request, {
    secret: getCronSecret(),
    sweep: () => {
      const database: Database = getDatabase();
      // Storage configuration is read only when a claimed event reaches the
      // processing consumer, so the request-scoped OIDC token is resolved as
      // late as possible (§18.2).
      const workload: OutboxWorkload = assetProcessingOutboxWorkload({
        assetProcessing: createAssetProcessingDao(database),
      });
      return runOutboxSweep(database, workload);
    },
  });
}
