import * as Effect from "effect/Effect";

import type { OutboxEvent } from "~/lib/db/db.types";
import { OutboxConsumerError } from "~/lib/outbox/outbox-errors.server";
import type { OutboxConsumer } from "~/lib/outbox/outbox.types";
import { assetProjectionAbsenceRequestedPayloadSchema } from "~/schemas/asset";
import type {
  RetrievalEnvironment,
  RetrievalProjectionId,
} from "~/schemas/retrieval-projection";

import { RetrievalProjectionError } from "./retrieval-projection-errors.server";
import type { RetrievalProjectionSynchronizer } from "./retrieval-projection-reconciler.server";
import type { RetrievalProjectionDao } from "./retrieval-projection.types";

type AdapterFailure<E> =
  | { readonly _tag: "Expected"; readonly error: E }
  | { readonly _tag: "Defect"; readonly defect: unknown };

export function retrievalProjectionAbsenceConsumer(input: {
  readonly dao: RetrievalProjectionDao;
  readonly synchronizer: RetrievalProjectionSynchronizer;
  readonly environment: RetrievalEnvironment;
}): OutboxConsumer {
  return Effect.fn("retrievalProjection.consumeAbsence")(function* (
    event: OutboxEvent,
  ) {
    const payload = assetProjectionAbsenceRequestedPayloadSchema.safeParse(
      event.payload,
    );
    if (!payload.success) {
      return yield* new OutboxConsumerError({
        classification: "invariant",
        eventId: event.id,
        eventType: event.eventType,
        message:
          "The retrieval-projection absence event does not carry a readable asset reference.",
      });
    }

    const projectionIds = yield* defectingPromise(() =>
      input.dao.requestAssetAbsent({
        assetId: payload.data.assetId,
        environment: input.environment,
      }),
    );
    yield* Effect.forEach(
      projectionIds,
      (projectionId: RetrievalProjectionId) =>
        projectionAttempt(input.synchronizer, projectionId, event),
      { concurrency: 1 },
    );
    yield* Effect.logInfo(
      `[retrieval-projection] desired absent asset=${payload.data.assetId} projections=${String(projectionIds.length)} event=${event.id}`,
    );
  });
}

function projectionAttempt(
  synchronizer: RetrievalProjectionSynchronizer,
  projectionId: RetrievalProjectionId,
  event: OutboxEvent,
): Effect.Effect<void, OutboxConsumerError> {
  return Effect.tryPromise({
    try: (signal) => synchronizer.syncProjection({ projectionId, signal }),
    catch: (error: unknown): AdapterFailure<OutboxConsumerError> => {
      if (error instanceof RetrievalProjectionError) {
        return {
          _tag: "Expected",
          error: new OutboxConsumerError({
            classification: error.classification,
            eventId: event.id,
            eventType: event.eventType,
            message: error.message,
          }),
        };
      }
      return { _tag: "Defect", defect: error };
    },
  }).pipe(
    Effect.catchAll((failure) =>
      failure._tag === "Expected"
        ? Effect.fail(failure.error)
        : Effect.die(failure.defect),
    ),
    Effect.asVoid,
  );
}

function defectingPromise<A>(operation: () => Promise<A>): Effect.Effect<A> {
  return Effect.promise(() => operation());
}
