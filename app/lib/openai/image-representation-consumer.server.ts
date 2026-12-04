import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";

import type { OutboxEvent } from "~/lib/db/db.types";
import { DEFAULT_MAX_OUTBOX_ATTEMPTS } from "~/lib/outbox/dispatch-policy";
import { OutboxConsumerError } from "~/lib/outbox/outbox-errors.server";
import type { OutboxConsumer } from "~/lib/outbox/outbox.types";
import { createBlobGateway } from "~/lib/storage/blob.server";
import { getBlobOidcCredentials } from "~/lib/storage/storage-env.server";
import { createOpenAIImageProfileProvider } from "~/lib/openai/openai-image-profile.server";
import { getOpenAIImageEnrichmentConfig } from "~/lib/openai/openai-env.server";
import {
  imageRepresentationRequestedPayloadSchema,
  type ImageRepresentationRequestedPayload,
} from "~/schemas/image-representation";

import { renderImageProfileMarkdown } from "./image-profile-markdown";
import { ImageRepresentationAttemptError } from "./image-representation-errors.server";
import {
  CURRENT_IMAGE_REPRESENTATION,
  type ImageRepresentationExecutionContract,
} from "./image-representation-policy";
import {
  ImageProfileService,
  ImageRepresentationBlobService,
  ImageRepresentationDaoService,
  imageRepresentationServicesLayer,
  type ImageProfileService as ImageProfileServiceType,
  type ImageRepresentationBlobService as ImageRepresentationBlobServiceType,
  type ImageRepresentationDaoService as ImageRepresentationDaoServiceType,
} from "./image-representation-services.server";
import type {
  GeneratedImageRepresentation,
  ImageProfileProvider,
  ImageRepresentationDao,
  ImageRepresentationWork,
} from "./image-representation.types";
import type { BlobGateway } from "~/lib/storage/storage.types";
import type { OutboxIdempotencyKey } from "~/schemas/outbox";

type Requirements =
  | ImageRepresentationDaoServiceType
  | ImageRepresentationBlobServiceType
  | ImageProfileServiceType;

export type ImageRepresentationOutcome =
  | {
      readonly status: "ready";
      readonly assetId: string;
      readonly jobId: string;
    }
  | {
      readonly status: "skipped";
      readonly assetId: string;
      readonly jobId: string;
      readonly reason: "already-ready" | "stale-event" | "not-eligible";
    };

export const generateImageRepresentationEffect: (input: {
  readonly payload: ImageRepresentationRequestedPayload;
  readonly contract: ImageRepresentationExecutionContract;
  readonly operationId: OutboxIdempotencyKey;
  readonly attemptedAt: Date;
  readonly terminalAttempt: boolean;
}) => Effect.Effect<
  ImageRepresentationOutcome,
  ImageRepresentationAttemptError,
  Requirements
> = Effect.fn("imageRepresentation.generate")(function (input) {
  return Effect.gen(function* () {
    if (
      input.payload.representationVersion !==
      input.contract.representationVersion
    ) {
      return yield* new ImageRepresentationAttemptError({
        classification: "transient",
        code: "unsupported_version",
        jobId: input.payload.jobId,
        message:
          "This deployment does not implement the requested image-representation version.",
      });
    }

    const dao = yield* ImageRepresentationDaoService;
    const blob = yield* ImageRepresentationBlobService;
    const provider = yield* ImageProfileService;
    const claim = yield* dao.claim({
      ...input.payload,
      contract: input.contract,
      attemptedAt: input.attemptedAt,
    });

    if (claim.status === "not-found") {
      return yield* new ImageRepresentationAttemptError({
        classification: "terminal",
        code: "not_found",
        jobId: input.payload.jobId,
        message: "Image enrichment was asked for a job that does not exist.",
      });
    }
    if (claim.status === "unsupported-version") {
      return yield* new ImageRepresentationAttemptError({
        classification: "transient",
        code: "unsupported_version",
        jobId: input.payload.jobId,
        message:
          "This deployment does not implement the requested image-representation version.",
      });
    }
    if (claim.status !== "claimed") {
      return {
        status: "skipped",
        assetId: input.payload.assetId,
        jobId: input.payload.jobId,
        reason: claim.status,
      } satisfies ImageRepresentationOutcome;
    }

    const work: ImageRepresentationWork = claim.work;
    return yield* Effect.gen(function* () {
      const bytes: Uint8Array = yield* blob.readPreview({ work });
      const generated: GeneratedImageRepresentation = yield* provider.analyze({
        work,
        contract: input.contract,
        operationId: input.operationId,
        imageBytes: bytes,
      });
      const recorded: boolean = yield* dao.recordReady({
        work,
        contract: input.contract,
        ...generated,
        searchableMarkdown: renderImageProfileMarkdown(generated.profile),
      });
      const outcome: ImageRepresentationOutcome = recorded
        ? { status: "ready", assetId: work.assetId, jobId: work.jobId }
        : {
            status: "skipped",
            assetId: work.assetId,
            jobId: work.jobId,
            reason: "not-eligible",
          };
      return outcome;
    }).pipe(
      Effect.catchAll((error: ImageRepresentationAttemptError) =>
        dao
          .recordAttemptFailure({
            work,
            terminal:
              input.terminalAttempt || error.classification !== "transient",
            errorCode: error.code,
          })
          .pipe(Effect.zipRight(Effect.fail(error))),
      ),
    );
  });
});

export function imageRepresentationConsumer(input: {
  readonly dao: ImageRepresentationDao;
  readonly blob: () => BlobGateway;
  readonly provider: () => ImageProfileProvider;
  /** Test/deployment seam for proving cross-version dispatch compatibility. */
  readonly contract?: ImageRepresentationExecutionContract;
  readonly providerTimeoutMs?: number;
  readonly blobTimeoutMs?: number;
}): OutboxConsumer {
  const layer: Layer.Layer<Requirements> =
    imageRepresentationServicesLayer(input);

  return Effect.fn("imageRepresentation.consumeRequested")(function* (
    event: OutboxEvent,
  ) {
    const payload = imageRepresentationRequestedPayloadSchema.safeParse(
      event.payload,
    );
    if (!payload.success) {
      return yield* new OutboxConsumerError({
        classification: "invariant",
        eventId: event.id,
        eventType: event.eventType,
        message:
          "The image-representation event does not carry a readable job reference.",
      });
    }

    const attemptedAt = new Date(yield* Clock.currentTimeMillis);
    const outcome: ImageRepresentationOutcome =
      yield* generateImageRepresentationEffect({
        payload: payload.data,
        contract: input.contract ?? CURRENT_IMAGE_REPRESENTATION,
        operationId: event.idempotencyKey,
        attemptedAt,
        terminalAttempt: event.attempts >= DEFAULT_MAX_OUTBOX_ATTEMPTS,
      }).pipe(
        Effect.provide(layer),
        Effect.mapError(
          (error: ImageRepresentationAttemptError) =>
            new OutboxConsumerError({
              classification: error.classification,
              eventId: event.id,
              eventType: event.eventType,
              message: error.message,
            }),
        ),
      );

    yield* Effect.logInfo(
      outcome.status === "ready"
        ? `[image-representation] ready asset=${outcome.assetId} job=${outcome.jobId} event=${event.id}`
        : `[image-representation] skipped asset=${outcome.assetId} job=${outcome.jobId} event=${event.id} reason=${outcome.reason}`,
    );
  });
}

/** The deployed consumer resolves both credentials only after a job is claimed. */
export function imageRepresentationOutboxConsumer(input: {
  readonly dao: ImageRepresentationDao;
}): OutboxConsumer {
  let blob: BlobGateway | undefined;
  let provider: ImageProfileProvider | undefined;
  return imageRepresentationConsumer({
    dao: input.dao,
    blob: () => (blob ??= createBlobGateway(getBlobOidcCredentials())),
    provider: () =>
      (provider ??= createOpenAIImageProfileProvider({
        config: getOpenAIImageEnrichmentConfig(),
      })),
  });
}
