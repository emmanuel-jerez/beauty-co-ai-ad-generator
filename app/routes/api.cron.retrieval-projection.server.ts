import type { OutboxWorkload } from "~/lib/outbox/outbox.types";
import { retrievalProjectionAbsenceConsumer } from "~/lib/openai/retrieval-projection-consumer.server";
import type { RetrievalProjectionSynchronizer } from "~/lib/openai/retrieval-projection-reconciler.server";
import type { RetrievalProjectionDao } from "~/lib/openai/retrieval-projection.types";
import type { RetrievalEnvironment } from "~/schemas/retrieval-projection";

import { RETRIEVAL_PROJECTION_OUTBOX_WORKLOAD_POLICY } from "./api.cron.retrieval-projection.policy";

export function retrievalProjectionOutboxWorkload(input: {
  readonly dao: RetrievalProjectionDao;
  readonly synchronizer: RetrievalProjectionSynchronizer;
  readonly environment: RetrievalEnvironment;
}): OutboxWorkload {
  return {
    ...RETRIEVAL_PROJECTION_OUTBOX_WORKLOAD_POLICY.dispatch,
    consumer: retrievalProjectionAbsenceConsumer(input),
  };
}
