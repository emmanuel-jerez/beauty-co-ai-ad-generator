import type { Database } from "~/lib/db/client.server";
import { dispatchOutboxBatch } from "~/lib/outbox/dispatcher.server";
import { createOutboxDao } from "~/lib/outbox/outbox.server";
import type { OutboxDispatchSummary } from "~/lib/outbox/outbox.types";

import { generationLaunchOutboxConsumer } from "./launch-consumer.server";
import { IMMEDIATE_GENERATION_LAUNCH_POLICY } from "./launch-policy";
import { projectGenerationLaunchTerminalFailure } from "./lifecycle.server";

/**
 * Claim and deliver at most one launch-lane event after a request commits.
 *
 * This is deliberately dispatch-only. Reconciliation stays in the scheduled
 * route, whose stale-claim threshold and batch budget are different work from
 * making a just-committed generation request feel immediate. Terminal
 * exhaustion still projects the visible authored-safe workflow failure, so a
 * final attempt spent on this path cannot leave a row silently queued.
 */
export async function dispatchImmediateGenerationLaunch(
  db: Database,
  now: Date = new Date(),
): Promise<OutboxDispatchSummary> {
  return dispatchOutboxBatch(
    createOutboxDao(db, {
      projectTerminalFailure: projectGenerationLaunchTerminalFailure,
    }),
    {
      ...IMMEDIATE_GENERATION_LAUNCH_POLICY.dispatch,
      now,
      consumer: generationLaunchOutboxConsumer(db),
    },
  );
}
