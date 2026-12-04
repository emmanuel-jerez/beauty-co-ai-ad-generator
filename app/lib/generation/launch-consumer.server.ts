import * as Effect from "effect/Effect";

import type { Database } from "~/lib/db/client.server";
import type { OutboxEvent } from "~/lib/db/db.types";
import { OutboxConsumerError } from "~/lib/outbox/outbox-errors.server";
import type { OutboxConsumer } from "~/lib/outbox/outbox.types";
import {
  cancelDurableWorkflow,
  startDurableWorkflow,
} from "~/lib/workflows/workflow-sdk.server";
import { logicalWorkflowLaunchId } from "~/lib/workflows/workflow-identity";
import {
  GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE,
  GENERATION_RUN_REQUESTED_EVENT_TYPE,
  generationCancellationRequestedPayloadSchema,
  generationRunRequestedPayloadSchema,
  type GenerationCancellationRequestedPayload,
  type GenerationRunRequestedPayload,
} from "~/schemas/generation";
import type { OutboxEventId } from "~/schemas/outbox";
import type { LogicalWorkflowLaunchId } from "~/schemas/workflow";
import { generationWorkflow } from "../../../workflows/generation";

import { applyGenerationLaunchEvent } from "./lifecycle.server";

export function generationLaunchOutboxConsumer(db: Database): OutboxConsumer {
  const launch = generationLaunchConsumer({
    start: async (input) =>
      startDurableWorkflow({
        logicalLaunchId: input.logicalLaunchId,
        workflow: generationWorkflow,
        args: [
          {
            workflowId: input.payload.workflowId,
            launchEventId: input.launchEventId,
            continuation: input.payload.continuation,
          },
        ],
      }),
    acknowledge: async (input) =>
      (
        await applyGenerationLaunchEvent(db, {
          workflowId: input.workflowId,
          event: {
            type: "acknowledge-sdk-start",
            sdkRunId: input.sdkRunId,
          },
          now: input.now,
        })
      ).cancelSdkRunIdsAfterCommit,
    cancel: cancelDurableWorkflow,
  });
  const cancellation = generationCancellationConsumer({
    request: async (input) =>
      (
        await applyGenerationLaunchEvent(db, {
          workflowId: input.workflowId,
          event: { type: "request-cancellation" },
          now: input.now,
        })
      ).cancelSdkRunIdsAfterCommit,
    cancel: cancelDurableWorkflow,
    confirm: async (input) => {
      await applyGenerationLaunchEvent(db, {
        workflowId: input.workflowId,
        event: { type: "confirm-cancellation" },
        now: input.now,
      });
    },
  });
  return (event) =>
    event.eventType === GENERATION_RUN_REQUESTED_EVENT_TYPE
      ? launch(event)
      : cancellation(event);
}

export interface GenerationLaunchConsumerDependencies {
  readonly start: (input: {
    readonly logicalLaunchId: LogicalWorkflowLaunchId;
    readonly launchEventId: OutboxEventId;
    readonly payload: GenerationRunRequestedPayload;
  }) => Promise<{ readonly sdkRunId: string }>;
  readonly acknowledge: (input: {
    readonly workflowId: GenerationRunRequestedPayload["workflowId"];
    readonly sdkRunId: string;
    readonly now: Date;
  }) => Promise<readonly string[]>;
  readonly cancel: (sdkRunId: string) => Promise<void>;
}

export function generationLaunchConsumer(
  dependencies: GenerationLaunchConsumerDependencies,
): OutboxConsumer {
  const consume: OutboxConsumer = Effect.fn("generation.launch.consume")(
    (event: OutboxEvent) =>
      Effect.tryPromise({
        try: async () => {
          const payload = generationRunRequestedPayloadSchema.safeParse(
            event.payload,
          );
          if (!payload.success) {
            throw consumerError(
              event,
              "invariant",
              "The generation launch event is invalid.",
            );
          }
          const launchId = logicalWorkflowLaunchId(event.id);
          const started = await dependencies.start({
            logicalLaunchId: launchId,
            launchEventId: event.id,
            payload: payload.data,
          });
          const cancelSdkRunIds = await dependencies.acknowledge({
            workflowId: payload.data.workflowId,
            sdkRunId: started.sdkRunId,
            now: new Date(),
          });
          await Promise.all(
            cancelSdkRunIds.map((sdkRunId) => dependencies.cancel(sdkRunId)),
          );
        },
        catch: (error: unknown) => {
          if (error instanceof OutboxConsumerError) return error;
          return consumerError(
            event,
            "transient",
            "The durable generation launch was not confirmed.",
          );
        },
      }),
  );
  return consume;
}

export interface GenerationCancellationConsumerDependencies {
  readonly request: (input: {
    readonly workflowId: GenerationCancellationRequestedPayload["workflowId"];
    readonly now: Date;
  }) => Promise<readonly string[]>;
  readonly cancel: (sdkRunId: string) => Promise<void>;
  readonly confirm: (input: {
    readonly workflowId: GenerationCancellationRequestedPayload["workflowId"];
    readonly now: Date;
  }) => Promise<void>;
}

/** Retry the external cancellation until both the SDK and app state agree. */
export function generationCancellationConsumer(
  dependencies: GenerationCancellationConsumerDependencies,
): OutboxConsumer {
  return Effect.fn("generation.cancellation.consume")((event: OutboxEvent) =>
    Effect.tryPromise({
      try: async () => {
        if (event.eventType !== GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE) {
          throw consumerError(
            event,
            "invariant",
            "The generation cancellation event type is invalid.",
          );
        }
        const payload = generationCancellationRequestedPayloadSchema.safeParse(
          event.payload,
        );
        if (!payload.success) {
          throw consumerError(
            event,
            "invariant",
            "The generation cancellation event is invalid.",
          );
        }
        const now = new Date();
        const targets = await dependencies.request({
          workflowId: payload.data.workflowId,
          now,
        });
        await Promise.all(targets.map((runId) => dependencies.cancel(runId)));
        await dependencies.confirm({
          workflowId: payload.data.workflowId,
          now: new Date(),
        });
      },
      catch: (error: unknown) => {
        if (error instanceof OutboxConsumerError) return error;
        return consumerError(
          event,
          "transient",
          "The durable generation cancellation was not confirmed.",
        );
      },
    }),
  );
}

function consumerError(
  event: OutboxEvent,
  classification: OutboxConsumerError["classification"],
  message: string,
): OutboxConsumerError {
  return new OutboxConsumerError({
    classification,
    eventId: event.id,
    eventType: event.eventType,
    message,
  });
}
