import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { classifyDatabaseFailure } from "~/lib/db/database-errors.server";
import { BlobGatewayError } from "~/lib/storage/blob-errors.server";
import type { BlobGateway } from "~/lib/storage/storage.types";

import {
  ImageRepresentationAttemptError,
  OpenAIImageProfileError,
} from "./image-representation-errors.server";
import {
  IMAGE_REPRESENTATION_MAX_RASTER_BYTES,
  IMAGE_REPRESENTATION_PROVIDER_TIMEOUT_MS,
} from "./image-representation-policy";
import type { ImageRepresentationExecutionContract } from "./image-representation-policy";
import type {
  ClaimImageRepresentationResult,
  GeneratedImageRepresentation,
  ImageProfileProvider,
  ImageRepresentationDao,
  ImageRepresentationWork,
  RecordImageRepresentationInput,
} from "./image-representation.types";
import type { OutboxIdempotencyKey } from "~/schemas/outbox";

const IMAGE_REPRESENTATION_BLOB_TIMEOUT_MS = 15_000;

export interface ImageRepresentationDaoService {
  readonly claim: (
    input: Parameters<ImageRepresentationDao["claim"]>[0],
  ) => Effect.Effect<
    ClaimImageRepresentationResult,
    ImageRepresentationAttemptError
  >;
  readonly recordReady: (
    input: RecordImageRepresentationInput,
  ) => Effect.Effect<boolean, ImageRepresentationAttemptError>;
  readonly recordAttemptFailure: (
    input: Parameters<ImageRepresentationDao["recordAttemptFailure"]>[0],
  ) => Effect.Effect<void, ImageRepresentationAttemptError>;
}

export interface ImageRepresentationBlobService {
  readonly readPreview: (input: {
    readonly work: ImageRepresentationWork;
  }) => Effect.Effect<Uint8Array, ImageRepresentationAttemptError>;
}

export interface ImageProfileService {
  readonly analyze: (input: {
    readonly work: ImageRepresentationWork;
    readonly contract: ImageRepresentationExecutionContract;
    readonly operationId: OutboxIdempotencyKey;
    readonly imageBytes: Uint8Array;
  }) => Effect.Effect<
    GeneratedImageRepresentation,
    ImageRepresentationAttemptError
  >;
}

export const ImageRepresentationDaoService =
  Context.GenericTag<ImageRepresentationDaoService>(
    "@beautyco/openai/image-representation-dao",
  );
export const ImageRepresentationBlobService =
  Context.GenericTag<ImageRepresentationBlobService>(
    "@beautyco/openai/image-representation-blob",
  );
export const ImageProfileService = Context.GenericTag<ImageProfileService>(
  "@beautyco/openai/image-profile",
);

export function imageRepresentationServicesLayer(input: {
  readonly dao: ImageRepresentationDao;
  readonly blob: () => BlobGateway;
  readonly provider: () => ImageProfileProvider;
  readonly providerTimeoutMs?: number;
  readonly blobTimeoutMs?: number;
}): Layer.Layer<
  | ImageRepresentationDaoService
  | ImageRepresentationBlobService
  | ImageProfileService
> {
  const claim: ImageRepresentationDaoService["claim"] = Effect.fn(
    "imageRepresentation.dao.claim",
  )((claimInput) =>
    databaseEffect(
      () => input.dao.claim(claimInput),
      claimInput.jobId,
      "The image-representation job could not be claimed.",
    ),
  );
  const recordReady: ImageRepresentationDaoService["recordReady"] = Effect.fn(
    "imageRepresentation.dao.recordReady",
  )((readyInput) =>
    databaseEffect(
      () => input.dao.recordReady(readyInput),
      readyInput.work.jobId,
      "The image representation could not be recorded.",
    ),
  );
  const recordAttemptFailure: ImageRepresentationDaoService["recordAttemptFailure"] =
    Effect.fn("imageRepresentation.dao.recordAttemptFailure")((failureInput) =>
      databaseEffect(
        () => input.dao.recordAttemptFailure(failureInput),
        failureInput.work.jobId,
        "The image-enrichment failure could not be recorded.",
      ),
    );

  const readPreview: ImageRepresentationBlobService["readPreview"] = Effect.fn(
    "imageRepresentation.blob.readPreview",
  )(({ work }) =>
    Effect.gen(function* () {
      const blob: BlobGateway = yield* configuredAdapter(
        input.blob,
        work.jobId,
        "Image enrichment cannot reach private storage on this deployment.",
      );
      return yield* adapterEffect(
        (signal) =>
          blob.readBytes(
            work.pathname,
            IMAGE_REPRESENTATION_MAX_RASTER_BYTES,
            signal,
          ),
        (error) =>
          error instanceof BlobGatewayError
            ? attemptError(
                error.classification,
                "storage",
                work.jobId,
                "The safe image preview could not be read.",
              )
            : undefined,
      );
    }).pipe(
      Effect.timeoutFail({
        duration: input.blobTimeoutMs ?? IMAGE_REPRESENTATION_BLOB_TIMEOUT_MS,
        onTimeout: () =>
          attemptError(
            "transient",
            "storage",
            work.jobId,
            "Private storage did not answer inside the image-enrichment read deadline.",
          ),
      }),
    ),
  );

  const analyze: ImageProfileService["analyze"] = Effect.fn(
    "imageRepresentation.openai.analyze",
  )(({ work, contract, operationId, imageBytes }) =>
    Effect.gen(function* () {
      const provider: ImageProfileProvider = yield* configuredAdapter(
        input.provider,
        work.jobId,
        "OpenAI image enrichment is not configured on this deployment.",
      );
      return yield* adapterEffect(
        (signal) =>
          provider.analyze({
            jobId: work.jobId,
            contract,
            operationId,
            imageBytes,
            contentType: work.contentType,
            signal,
          }),
        (error) =>
          error instanceof OpenAIImageProfileError
            ? attemptError(
                error.classification,
                error.code,
                work.jobId,
                error.message,
              )
            : undefined,
      );
    }).pipe(
      Effect.timeoutFail({
        duration:
          input.providerTimeoutMs ?? IMAGE_REPRESENTATION_PROVIDER_TIMEOUT_MS,
        onTimeout: () =>
          attemptError(
            "transient",
            "deadline",
            work.jobId,
            "OpenAI did not answer inside the image-enrichment deadline.",
          ),
      }),
    ),
  );

  return Layer.mergeAll(
    Layer.succeed(ImageRepresentationDaoService, {
      claim,
      recordReady,
      recordAttemptFailure,
    }),
    Layer.succeed(ImageRepresentationBlobService, { readPreview }),
    Layer.succeed(ImageProfileService, { analyze }),
  );
}

function configuredAdapter<A>(
  factory: () => A,
  jobId: string,
  message: string,
): Effect.Effect<A, ImageRepresentationAttemptError> {
  return Effect.try({
    try: factory,
    catch: (error): AdapterFailure<ImageRepresentationAttemptError> =>
      error instanceof Error
        ? {
            _tag: "Expected",
            error: attemptError("terminal", "configuration", jobId, message),
          }
        : { _tag: "Defect", defect: error },
  }).pipe(
    Effect.catchAll((failure) =>
      failure._tag === "Expected"
        ? Effect.fail(failure.error)
        : Effect.die(failure.defect),
    ),
  );
}

function databaseEffect<A>(
  operation: () => Promise<A>,
  jobId: string,
  message: string,
): Effect.Effect<A, ImageRepresentationAttemptError> {
  return adapterEffect(operation, (error) => {
    if (error instanceof ImageRepresentationAttemptError) return error;
    const classification = classifyDatabaseFailure(error);
    return classification === undefined
      ? undefined
      : attemptError(classification, "persistence", jobId, message);
  });
}

function attemptError(
  classification: ImageRepresentationAttemptError["classification"],
  code: ImageRepresentationAttemptError["code"],
  jobId: string,
  message: string,
): ImageRepresentationAttemptError {
  return new ImageRepresentationAttemptError({
    classification,
    code,
    jobId,
    message,
  });
}

type AdapterFailure<E> =
  | { readonly _tag: "Expected"; readonly error: E }
  | { readonly _tag: "Defect"; readonly defect: unknown };

const adapterEffect: <A, E>(
  operation: (signal: AbortSignal) => PromiseLike<A>,
  classify: (error: unknown) => E | undefined,
) => Effect.Effect<A, E> = Effect.fn("imageRepresentation.adapterEffect")(
  function <A, E>(
    operation: (signal: AbortSignal) => PromiseLike<A>,
    classify: (error: unknown) => E | undefined,
  ) {
    return Effect.tryPromise({
      try: operation,
      catch: (error): AdapterFailure<E> => {
        const expected = classify(error);
        return expected === undefined
          ? { _tag: "Defect", defect: error }
          : { _tag: "Expected", error: expected };
      },
    }).pipe(
      Effect.catchAll((failure) =>
        failure._tag === "Expected"
          ? Effect.fail(failure.error)
          : Effect.die(failure.defect),
      ),
    );
  },
);
