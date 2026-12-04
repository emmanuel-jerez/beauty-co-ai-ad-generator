import type { OutboxWorkload } from "~/lib/outbox/outbox.types";
import type { OutboxSweepSummary } from "~/lib/outbox/outbox.types";
import { imageRepresentationOutboxConsumer } from "~/lib/openai/image-representation-consumer.server";
import { IMAGE_REPRESENTATION_RECONCILIATION_LIMIT } from "~/lib/openai/image-representation-policy";
import type { ImageRepresentationDao } from "~/lib/openai/image-representation.types";

import { IMAGE_ENRICHMENT_OUTBOX_WORKLOAD_POLICY } from "./api.cron.image-enrichment.policy";

export function imageEnrichmentOutboxWorkload(input: {
  readonly representations: ImageRepresentationDao;
}): OutboxWorkload {
  return {
    ...IMAGE_ENRICHMENT_OUTBOX_WORKLOAD_POLICY.dispatch,
    consumer: imageRepresentationOutboxConsumer({ dao: input.representations }),
  };
}

/**
 * Keep the product job and its delivery record convergent on both sides of a
 * sweep. The leading pass repairs a prior invocation that died after the
 * outbox became terminal; the trailing pass exposes failures created by this
 * invocation without waiting for the next cron tick.
 */
export async function runImageEnrichmentSweep(input: {
  readonly representations: ImageRepresentationDao;
  readonly sweep: (workload: OutboxWorkload) => Promise<OutboxSweepSummary>;
}): Promise<OutboxSweepSummary> {
  await reconcileFailedDeliveries(input.representations);
  const enqueued: number = await input.representations.reconcileCurrent({
    limit: IMAGE_REPRESENTATION_RECONCILIATION_LIMIT,
  });
  if (enqueued > 0) {
    console.info(
      `[image-representation] reconciliation enqueued=${String(enqueued)}`,
    );
  }
  const workload: OutboxWorkload = imageEnrichmentOutboxWorkload({
    representations: input.representations,
  });
  const summary: OutboxSweepSummary = await input.sweep(workload);
  await reconcileFailedDeliveries(input.representations);
  return summary;
}

async function reconcileFailedDeliveries(
  representations: ImageRepresentationDao,
): Promise<void> {
  const failed: number = await representations.reconcileFailedDeliveries();
  if (failed > 0) {
    console.warn(
      `[image-representation] reconciled terminal deliveries=${String(failed)}`,
    );
  }
}
