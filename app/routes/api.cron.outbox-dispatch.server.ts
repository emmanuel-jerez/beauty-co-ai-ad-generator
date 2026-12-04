import type * as Redacted from "effect/Redacted";

import { authorizeCronRequest } from "~/lib/cron/cron-auth.server";
import { logFailure } from "~/lib/observability/failure-log.server";
import type {
  OutboxSweepSummary,
  OutboxWorkload,
} from "~/lib/outbox/outbox.types";
import { assetProcessingOutboxConsumer } from "~/lib/processing/processing-consumer.server";
import type { AssetProcessingDao } from "~/lib/processing/processing.types";

import { ASSET_PROCESSING_OUTBOX_WORKLOAD_POLICY } from "./api.cron.outbox-dispatch.policy";
import type { OutboxDispatchCronResponse } from "./api.cron.outbox-dispatch.types";

/**
 * The outbox sweep's request handling, with the environment and the sweep
 * itself passed in.
 *
 * Separated from the route module so the paths that matter most are ordinary
 * unit tests: a request with no credential, a request with the wrong one, and a
 * deployment where the secret was never configured. Those are exactly the paths
 * nobody exercises by hand, and exactly the ones whose regression is a public
 * endpoint that runs work for anyone who finds it.
 */

const ROUTE_NAME = "outbox-dispatch";

/** What a failed sweep tells the caller. The detail goes to the logs. */
const PUBLIC_FAILURE_ERROR = "outbox dispatch failed";

/**
 * The one workload this route is deployed to execute.
 *
 * The policy carries the eligible event types and every in-process budget. The
 * database claim sees the same type list, so an event from a newer producer
 * stays pending on a revision that cannot execute it. A different cost class
 * gets a different scheduled route and never shares this one's capacity.
 */
export function assetProcessingOutboxWorkload(consumers: {
  readonly assetProcessing: AssetProcessingDao;
}): OutboxWorkload {
  return {
    ...ASSET_PROCESSING_OUTBOX_WORKLOAD_POLICY.dispatch,
    consumer: assetProcessingOutboxConsumer({
      dao: consumers.assetProcessing,
    }),
  };
}

export interface OutboxDispatchCronDeps {
  readonly secret: Redacted.Redacted<string> | undefined;
  readonly sweep: () => Promise<OutboxSweepSummary>;
  readonly routeName?: string;
}

export async function handleOutboxDispatchCron(
  request: Request,
  deps: OutboxDispatchCronDeps,
): Promise<Response> {
  const routeName: string = deps.routeName ?? ROUTE_NAME;
  const authorization = authorizeCronRequest({
    authorizationHeader: request.headers.get("authorization"),
    secret: deps.secret,
  });

  if (authorization.kind === "unconfigured") {
    // Refusing rather than running is the whole point: a scheduled route with
    // no secret is a public endpoint that mutates the database, and the fix is
    // an environment variable rather than a code change.
    console.warn(`[cron/${routeName}] CRON_SECRET is not set; refusing to run`);
    return jsonResponse(
      { success: false, error: "CRON_SECRET is not configured" },
      401,
    );
  }

  if (authorization.kind === "unauthorized") {
    return jsonResponse({ success: false, error: "unauthorized" }, 401);
  }

  try {
    const summary: OutboxSweepSummary = await deps.sweep();
    return jsonResponse({ success: true, data: summary }, 200);
  } catch (error: unknown) {
    logFailure({ scope: `cron/${routeName}`, summary: "failed", error });
    // The caller is Vercel's scheduler, which only reads the status code, so
    // the message is deliberately uninformative: a public endpoint that
    // explains its database failures explains them to everyone.
    return jsonResponse({ success: false, error: PUBLIC_FAILURE_ERROR }, 500);
  }
}

function jsonResponse(
  body: OutboxDispatchCronResponse,
  status: number,
): Response {
  return Response.json(body, {
    status,
    // A cron response is a report about one moment. Nothing should ever store
    // it, and the route sits outside the protected layout, so its cache policy
    // is stated here rather than inherited from the wall.
    headers: { "Cache-Control": "private, no-store" },
  });
}
