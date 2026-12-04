import { randomUUID } from "node:crypto";
import { inspect } from "node:util";

import { DatabaseError } from "@neondatabase/serverless";
import type { HeadBlobResult } from "@vercel/blob";
import { DrizzleQueryError } from "drizzle-orm";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/TestClock";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { UnexpectedBoundaryError } from "~/lib/effect/execution-boundary.server";
import {
  interruptOnceStarted,
  runOnTestClock,
  runWithTestClock,
} from "~/lib/effect/test-execution.server";
import {
  blobUploadIntentIdSchema,
  quarantinePathnameSchema,
  uploadExpirationClaimIdSchema,
} from "~/schemas/storage";

import { BlobGatewayError } from "./blob-errors.server";
import { STORAGE_EXPIRATION_PROVIDER_TIMEOUT_MS } from "./storage-policy";
import type {
  BlobGateway,
  BlobUploadIntentDao,
  ExpirationClaim,
} from "./storage.types";

import {
  sweepExpiredUploads,
  sweepExpiredUploadsEffect,
} from "./upload-expiry.server";
import {
  UploadExpiryClaimError,
  UploadExpiryPersistenceError,
  UploadExpiryProviderError,
} from "./upload-expiry-errors.server";
import {
  UploadExpiryBlobService,
  UploadExpiryDaoService,
  uploadExpiryServicesLayer,
  type UploadExpiryBlobService as UploadExpiryBlobServiceType,
  type UploadExpiryDaoService as UploadExpiryDaoServiceType,
} from "./upload-expiry-services.server";

const NOW = new Date("2026-08-20T12:00:00.000Z");

/** Stands in for the credentials a driver error carries in its own message. */
const SENTINEL = "postgresql://app:hunter2@db.internal:5432/neondb";
const CLAIM_ID = uploadExpirationClaimIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);

function databaseFailure(message: string, code: string): DrizzleQueryError {
  const error = new DatabaseError(message, 0, "error");
  error.code = code;
  return new DrizzleQueryError("private query", [], error);
}

function claim(label: string, uploaded: boolean): ExpirationClaim {
  const id = blobUploadIntentIdSchema.parse(randomUUID());
  return {
    id,
    assetId: "44444444-4444-4444-8444-444444444444",
    pathname: quarantinePathnameSchema.parse(`quarantine/${id}/original.png`),
    etag: uploaded ? `etag-${label}` : null,
    uploadedAt: uploaded ? new Date("2026-08-19T12:00:00.000Z") : null,
    claimId: CLAIM_ID,
  };
}

function daoWithClaims(claims: ExpirationClaim[]): BlobUploadIntentDao {
  return {
    create: vi.fn(),
    findSignable: vi.fn(),
    markAuthorized: vi.fn(),
    completeUpload: vi.fn(),
    reconcileClaimedUpload: vi.fn((): Promise<"recorded"> =>
      Promise.resolve("recorded"),
    ),
    claimExpired: vi.fn(() => Promise.resolve(claims)),
    completeExpiration: vi.fn(() => Promise.resolve(true)),
    releaseExpiration: vi.fn(() => Promise.resolve()),
  };
}

function blobGateway(): BlobGateway {
  return {
    issueUploadToken: vi.fn(),
    createReadGrant: vi.fn(),
    head: vi.fn(),
    headIfExists: vi.fn(() => Promise.resolve(null)),
    delete: vi.fn(() => Promise.resolve()),
    readBytes: vi.fn(),
    writeBytes: vi.fn(),
  };
}

function storedBlob(due: ExpirationClaim): HeadBlobResult {
  return {
    url: "https://store.private.blob.vercel-storage.com/object",
    downloadUrl:
      "https://store.private.blob.vercel-storage.com/object?download=1",
    pathname: due.pathname,
    size: 512,
    uploadedAt: NOW,
    contentType: "image/png",
    contentDisposition: "inline",
    cacheControl: "public, max-age=60",
    etag: `stored-${due.id}`,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("expired upload sweep", () => {
  it("makes every expired pathname absent and reports confirmed uploads", async () => {
    const dao = daoWithClaims([
      claim("uploaded", true),
      claim("unused", false),
    ]);
    const blob = blobGateway();

    const summary = await sweepExpiredUploads(dao, blob, {
      now: NOW,
      claimId: CLAIM_ID,
    });

    expect(summary).toEqual({
      claimed: 2,
      deleted: 2,
      confirmedUploads: 1,
      reconciledUploads: 0,
      failed: 0,
    });
    expect(blob.delete).toHaveBeenCalledTimes(2);
    expect(dao.completeExpiration).toHaveBeenCalledTimes(2);
  });

  it("keeps a failed delete claim because the provider outcome is uncertain", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const due = claim("failed", true);
    const dao = daoWithClaims([due]);
    const blob = blobGateway();
    vi.mocked(blob.delete).mockRejectedValue(
      new BlobGatewayError({
        classification: "transient",
        operation: "delete",
        message: "Private Blob storage could not complete an expiry operation.",
      }),
    );

    const summary = await sweepExpiredUploads(dao, blob, { now: NOW });

    expect(summary.failed).toBe(1);
    expect(dao.releaseExpiration).not.toHaveBeenCalled();
    expect(dao.completeExpiration).not.toHaveBeenCalled();
  });

  it("retries a transient Blob failure once inside the current claim", async () => {
    const due = claim("transient", true);
    const dao = daoWithClaims([due]);
    const blob = blobGateway();
    vi.mocked(blob.delete)
      .mockRejectedValueOnce(
        new BlobGatewayError({
          classification: "transient",
          operation: "delete",
          message:
            "Private Blob storage could not complete an expiry operation.",
        }),
      )
      .mockResolvedValueOnce(undefined);

    const summary = await sweepExpiredUploads(dao, blob, { now: NOW });

    expect(blob.delete).toHaveBeenCalledTimes(2);
    expect(dao.completeExpiration).toHaveBeenCalledOnce();
    expect(summary.deleted).toBe(1);
  });

  it("does not retry a terminal provider failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const due = claim("terminal", true);
    const dao = daoWithClaims([due]);
    const blob = blobGateway();
    vi.mocked(blob.delete).mockRejectedValue(
      new BlobGatewayError({
        classification: "terminal",
        operation: "delete",
        message: "Private Blob storage could not complete an expiry operation.",
      }),
    );

    const summary = await sweepExpiredUploads(dao, blob, { now: NOW });

    expect(blob.delete).toHaveBeenCalledOnce();
    expect(dao.releaseExpiration).not.toHaveBeenCalled();
    expect(summary.failed).toBe(1);
  });

  it("retains the claim after the provider schedule is exhausted", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const due = claim("exhausted", true);
    const dao = daoWithClaims([due]);
    const blob = blobGateway();
    vi.mocked(blob.delete).mockRejectedValue(
      new BlobGatewayError({
        classification: "transient",
        operation: "delete",
        message: "Private Blob storage could not complete an expiry operation.",
      }),
    );

    const summary = await sweepExpiredUploads(dao, blob, { now: NOW });

    expect(blob.delete).toHaveBeenCalledTimes(2);
    expect(dao.releaseExpiration).not.toHaveBeenCalled();
    expect(summary.failed).toBe(1);
  });

  it("reconciles an uploaded object when its callback lost the claim race", async () => {
    const due = claim("late-callback", false);
    const dao = daoWithClaims([due]);
    const blob = blobGateway();
    const stored = storedBlob(due);
    vi.mocked(blob.headIfExists).mockResolvedValue(stored);

    const summary = await sweepExpiredUploads(dao, blob, {
      now: NOW,
      quarantineTtlMs: 24 * 60 * 60 * 1_000,
    });

    expect(dao.reconcileClaimedUpload).toHaveBeenCalledWith({
      claim: due,
      blob: stored,
      now: NOW,
      quarantineExpiresAt: new Date("2026-08-21T12:00:00.000Z"),
    });
    expect(blob.delete).not.toHaveBeenCalled();
    expect(dao.completeExpiration).not.toHaveBeenCalled();
    expect(summary).toEqual({
      claimed: 1,
      deleted: 0,
      confirmedUploads: 0,
      reconciledUploads: 1,
      failed: 0,
    });
  });

  it("uses the inspected ETag when an existing object violates its intent", async () => {
    const due = claim("mismatch", false);
    const dao = daoWithClaims([due]);
    const blob = blobGateway();
    const stored = storedBlob(due);
    vi.mocked(blob.headIfExists).mockResolvedValue(stored);
    vi.mocked(dao.reconcileClaimedUpload).mockResolvedValue("mismatch");

    await sweepExpiredUploads(dao, blob, { now: NOW });

    expect(blob.delete).toHaveBeenCalledWith(
      due.pathname,
      stored.etag,
      expect.any(AbortSignal),
    );
    expect(dao.completeExpiration).toHaveBeenCalledWith({
      claim: due,
      now: NOW,
    });
  });

  it("sanitizes claim failures at the promise boundary", async () => {
    const dao = daoWithClaims([]);
    const blob = blobGateway();
    vi.mocked(dao.claimExpired).mockRejectedValue(
      databaseFailure("DATABASE_URL=must-not-escape", "08006"),
    );

    await expect(sweepExpiredUploads(dao, blob, { now: NOW })).rejects.toThrow(
      "Expired upload intents could not be claimed.",
    );
    await expect(
      sweepExpiredUploads(dao, blob, { now: NOW }),
    ).rejects.not.toThrow("must-not-escape");
  });

  it("hands the Promise caller the tagged failure, not a copy of its text", async () => {
    // The cron route catches the authored error itself and keeps `_tag` and
    // `classification`, so it can tell a transient claim failure from an
    // invariant one without parsing a sentence.
    const dao = daoWithClaims([]);
    const blob = blobGateway();
    vi.mocked(dao.claimExpired).mockRejectedValue(
      databaseFailure("private database detail", "08006"),
    );

    const caught: unknown = await sweepExpiredUploads(dao, blob, {
      now: NOW,
    }).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(UploadExpiryClaimError);
    expect(caught instanceof UploadExpiryClaimError ? caught._tag : "").toBe(
      "UploadExpiryClaimError",
    );
    expect(
      caught instanceof UploadExpiryClaimError ? caught.classification : "",
    ).toBe("transient");
  });

  it("lets nothing an unrecognized rejection carried reach the Promise caller", async () => {
    // An unrecognized rejection is a defect, and a driver or provider error
    // carries the credential or URL it failed with. The cron route logs what it
    // catches, so nothing about the defect may survive this boundary.
    const dao = daoWithClaims([]);
    const blob = blobGateway();
    vi.mocked(dao.claimExpired).mockRejectedValue(
      new Error(`connect failed: ${SENTINEL}`),
    );

    const caught: unknown = await sweepExpiredUploads(dao, blob, {
      now: NOW,
    }).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(UnexpectedBoundaryError);
    expect(inspect(caught, { depth: null })).not.toContain(SENTINEL);
  });

  it("reads the clock when the sweep runs, not when it was described", async () => {
    // Every window this sweep works from — the callback grace, the stale-claim
    // cutoff, the quarantine deadline — is derived from one moment, so it has to
    // be the moment the sweep ran rather than the moment it was described. The
    // clock moved here is Effect's own, which is the one the sweep reads.
    const describedAt = new Date("2026-08-20T12:00:00.000Z");
    const ranAt = new Date("2026-08-20T13:00:00.000Z");
    const dao = daoWithClaims([]);
    const blob = blobGateway();

    await runWithTestClock(
      Effect.gen(function* () {
        yield* TestClock.setTime(describedAt);
        const program = sweepExpiredUploadsEffect({
          claimId: CLAIM_ID,
        });
        yield* TestClock.setTime(ranAt);
        return yield* program.pipe(
          Effect.provide(uploadExpiryServicesLayer(dao, blob)),
        );
      }),
    );

    expect(dao.claimExpired).toHaveBeenCalledWith(
      expect.objectContaining({ now: ranAt }),
    );
  });

  it("collects a persistence failure while a neighbour completes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = claim("bad-persistence", false);
    const good = claim("good-persistence", true);
    const dao = daoWithClaims([bad, good]);
    const blob = blobGateway();
    vi.mocked(blob.headIfExists).mockImplementation((pathname) =>
      pathname === bad.pathname
        ? Promise.reject(
            new UploadExpiryProviderError({
              classification: "terminal",
              operation: "inspect-object",
              intentId: bad.id,
              message: "The first inspection is terminal.",
            }),
          )
        : Promise.resolve(null),
    );
    vi.mocked(dao.releaseExpiration).mockImplementation(({ claim: due }) =>
      due.id === bad.id
        ? Promise.reject(
            new UploadExpiryPersistenceError({
              classification: "transient",
              operation: "release-expiration",
              intentId: due.id,
              message: "The failed claim could not be released.",
            }),
          )
        : Promise.resolve(),
    );

    await expect(sweepExpiredUploads(dao, blob, { now: NOW })).rejects.toThrow(
      "The failed claim could not be released.",
    );
    expect(dao.completeExpiration).toHaveBeenCalledWith({
      claim: good,
      now: NOW,
    });
  });

  it("keeps a post-delete claim while preserving its persistence failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = claim("failed-completion", true);
    const good = claim("good-neighbour", true);
    const dao = daoWithClaims([bad, good]);
    const blob = blobGateway();
    const persistenceFailure = new UploadExpiryPersistenceError({
      classification: "transient",
      operation: "complete-expiration",
      intentId: bad.id,
      message: "The deleted object outcome could not be committed.",
    });
    vi.mocked(dao.completeExpiration).mockImplementation(({ claim: due }) =>
      due.id === bad.id
        ? Promise.reject(persistenceFailure)
        : Promise.resolve(true),
    );

    await expect(sweepExpiredUploads(dao, blob, { now: NOW })).rejects.toThrow(
      persistenceFailure.message,
    );
    expect(dao.releaseExpiration).not.toHaveBeenCalledWith({ claim: bad });
    expect(dao.completeExpiration).toHaveBeenCalledWith({
      claim: good,
      now: NOW,
    });
  });

  it("keeps an unknown DAO rejection in the defect channel", async () => {
    const defect = new Error("expiry DAO implementation defect");
    const dao = daoWithClaims([]);
    const blob = blobGateway();
    vi.mocked(dao.claimExpired).mockRejectedValue(defect);
    const exit = await Effect.runPromiseExit(
      sweepExpiredUploadsEffect({ now: NOW }).pipe(
        Effect.provide(uploadExpiryServicesLayer(dao, blob)),
      ),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const died = Cause.dieOption(exit.cause);
      expect(Option.isSome(died)).toBe(true);
      if (Option.isSome(died)) {
        expect(Cause.originalError(died.value)).toBe(defect);
      }
    }
  });

  it("keeps an unknown Blob rejection in the defect channel", async () => {
    const due = claim("blob-defect", true);
    const defect = new Error("Blob gateway implementation defect");
    const dao = daoWithClaims([due]);
    const blob = blobGateway();
    vi.mocked(blob.delete).mockRejectedValue(defect);
    const exit = await Effect.runPromiseExit(
      sweepExpiredUploadsEffect({ now: NOW }).pipe(
        Effect.provide(uploadExpiryServicesLayer(dao, blob)),
      ),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const died = Cause.dieOption(exit.cause);
      expect(Option.isSome(died)).toBe(true);
      if (Option.isSome(died)) {
        expect(Cause.originalError(died.value)).toBe(defect);
      }
    }
    expect(dao.releaseExpiration).not.toHaveBeenCalled();
  });

  it("keeps programming defects out of the expected provider channel", async () => {
    const due = claim("defect", true);
    const layer = effectServicesLayer(effectDao([due]), {
      headIfExists: () => Effect.succeed(null),
      delete: () => Effect.die(new Error("programming defect")),
    });
    const exit = await Effect.runPromiseExit(
      sweepExpiredUploadsEffect({ now: NOW }).pipe(Effect.provide(layer)),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const defect = Cause.dieOption(exit.cause);
      expect(Option.isSome(defect)).toBe(true);
      if (Option.isSome(defect)) {
        expect(Cause.originalError(defect.value)).toEqual(
          new Error("programming defect"),
        );
      }
    }
  });

  it("interrupts cooperatively without completing or releasing the claim", async () => {
    const due = claim("interrupted", true);
    const dao = daoWithClaims([due]);
    const blob = blobGateway();

    const exit = await interruptOnceStarted((started) => {
      vi.mocked(blob.delete).mockImplementation(
        () =>
          new Promise<void>(() => {
            started();
          }),
      );
      return sweepExpiredUploadsEffect({ now: NOW }).pipe(
        Effect.provide(uploadExpiryServicesLayer(dao, blob)),
      );
    });

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit))
      expect(Cause.isInterrupted(exit.cause)).toBe(true);
    expect(dao.completeExpiration).not.toHaveBeenCalled();
    expect(dao.releaseExpiration).not.toHaveBeenCalled();
  });

  it("keeps the configured concurrency bound at one", async () => {
    let active = 0;
    let maximumActive = 0;
    // Each delete occupies the sweep long enough that a second one starting
    // would have to overlap it. The wait is on the clock the test moves, so
    // three of them cost one adjustment rather than three real pauses.
    const HELD_MS = 1_000;
    const layer = effectServicesLayer(
      effectDao([
        claim("serial-a", true),
        claim("serial-b", true),
        claim("serial-c", true),
      ]),
      {
        headIfExists: () => Effect.succeed(null),
        delete: () =>
          Effect.gen(function* () {
            active += 1;
            maximumActive = Math.max(maximumActive, active);
            yield* Effect.sleep(HELD_MS);
            active -= 1;
          }),
      },
    );

    await runOnTestClock(
      sweepExpiredUploadsEffect({ now: NOW }).pipe(Effect.provide(layer)),
      HELD_MS * 3,
    );

    expect(maximumActive).toBe(1);
  });
});

function effectDao(
  claims: ReadonlyArray<ExpirationClaim>,
): UploadExpiryDaoServiceType {
  return {
    claimExpired: () => Effect.succeed(claims),
    reconcileClaimedUpload: () => Effect.succeed("recorded"),
    completeExpiration: () => Effect.succeed(true),
    releaseExpiration: () => Effect.succeed(undefined),
  };
}

function effectServicesLayer(
  dao: UploadExpiryDaoServiceType,
  blob: UploadExpiryBlobServiceType,
): Layer.Layer<UploadExpiryDaoServiceType | UploadExpiryBlobServiceType> {
  return Layer.merge(
    Layer.succeed(UploadExpiryDaoService, dao),
    Layer.succeed(UploadExpiryBlobService, blob),
  );
}

/**
 * What happens to a Blob call that never answers.
 *
 * The case these exist for is not a store that fails — that path is covered
 * above — but one that neither fails nor returns. Left alone it consumes the
 * whole 60-second invocation, and the two dozen other claims this sweep is
 * holding go back to waiting for the stale-claim timeout with nothing recorded
 * about any of them. The per-attempt deadline turns that into an ordinary
 * failed record, and the abort signal is what stops the request the sweep has
 * given up on from continuing to run.
 *
 * These run on Effect's test clock, so the layer under test carries the policy's
 * own ten seconds — the number `storage-policy.ts` argues — rather than a
 * millisecond stand-in that only shows a bound exists. Two attempts at that
 * bound cost one clock adjustment and no real waiting.
 */
describe("a Blob operation that never answers", () => {
  // Exactly one attempt and its immediate re-attempt. Neither retry schedule
  // carries backoff — the durable outbox ladder owns that — so twice the bound
  // covers both and nothing more. A schedule that gained a delay would need
  // this to grow with it, and would hang here rather than fail if it did not.
  const BOTH_ATTEMPTS_MS = STORAGE_EXPIRATION_PROVIDER_TIMEOUT_MS * 2;

  it("keeps the uncertain claim with a recorded failure instead of hanging", async () => {
    const due = claim("hung", true);
    const dao = daoWithClaims([due]);
    const blob = blobGateway();
    vi.mocked(blob.delete).mockReturnValue(new Promise<void>(() => {}));

    const summary = await runOnTestClock(
      sweepExpiredUploadsEffect({ now: NOW }).pipe(
        Effect.provide(uploadExpiryServicesLayer(dao, blob)),
      ),
      BOTH_ATTEMPTS_MS,
    );

    expect(summary).toEqual({
      claimed: 1,
      deleted: 0,
      confirmedUploads: 0,
      reconciledUploads: 0,
      failed: 1,
    });
    expect(dao.releaseExpiration).not.toHaveBeenCalled();
    expect(dao.completeExpiration).not.toHaveBeenCalled();
  });

  it("bounds each attempt rather than the sequence of them", async () => {
    // The sweep's one immediate retry is worth having only if the second
    // attempt gets a deadline of its own; a bound around the retry as a whole
    // would spend it on the first hung call, and the second call below would
    // never be made.
    const dao = daoWithClaims([claim("hung-twice", true)]);
    const blob = blobGateway();
    vi.mocked(blob.delete).mockReturnValue(new Promise<void>(() => {}));

    await runOnTestClock(
      sweepExpiredUploadsEffect({ now: NOW }).pipe(
        Effect.provide(uploadExpiryServicesLayer(dao, blob)),
      ),
      BOTH_ATTEMPTS_MS,
    );

    expect(blob.delete).toHaveBeenCalledTimes(2);
  });

  it("aborts the request it gave up on rather than leaving it running", async () => {
    const dao = daoWithClaims([claim("aborted", true)]);
    const blob = blobGateway();
    const signals: AbortSignal[] = [];
    vi.mocked(blob.delete).mockImplementation((_pathname, _etag, signal) => {
      if (signal !== undefined) signals.push(signal);
      return new Promise<void>(() => {});
    });

    await runOnTestClock(
      sweepExpiredUploadsEffect({ now: NOW }).pipe(
        Effect.provide(uploadExpiryServicesLayer(dao, blob)),
      ),
      BOTH_ATTEMPTS_MS,
    );

    expect(signals).toHaveLength(2);
    for (const signal of signals) expect(signal.aborted).toBe(true);
  });

  it("uses a caller's bound in place of the policy default", async () => {
    // The layer parameter exists so a caller can name a shorter deadline than
    // the route's budget implies. Advancing only as far as that bound ends the
    // attempt at all only because the override replaced the ten-second default.
    const CALLER_MS = 500;
    const dao = daoWithClaims([claim("caller-bound", true)]);
    const blob = blobGateway();
    vi.mocked(blob.delete).mockReturnValue(new Promise<void>(() => {}));

    const summary = await runOnTestClock(
      sweepExpiredUploadsEffect({ now: NOW }).pipe(
        Effect.provide(uploadExpiryServicesLayer(dao, blob, CALLER_MS)),
      ),
      CALLER_MS * 2,
    );

    expect(summary.failed).toBe(1);
  });

  it("aborts the request when the whole sweep is interrupted", async () => {
    const dao = daoWithClaims([claim("interrupted-signal", true)]);
    const blob = blobGateway();
    let observed: AbortSignal | undefined;

    await interruptOnceStarted((started) => {
      vi.mocked(blob.delete).mockImplementation((_pathname, _etag, signal) => {
        observed = signal;
        started();
        return new Promise<void>(() => {});
      });
      return sweepExpiredUploadsEffect({ now: NOW }).pipe(
        Effect.provide(uploadExpiryServicesLayer(dao, blob)),
      );
    });

    expect(observed?.aborted).toBe(true);
  });

  it("leaves the claim-protocol writes uncancellable", async () => {
    // Deliberate, and recorded at the adapter: the pinned driver takes no
    // signal, and a write cancelled between the store and the row is the
    // inconsistency the claim protocol exists to avoid. Asserted by arity so
    // that threading one through later has to be a decision rather than a
    // spread.
    const due = claim("uncancellable", true);
    const dao = daoWithClaims([due]);
    const blob = blobGateway();

    await sweepExpiredUploads(dao, blob, { now: NOW });

    for (const call of [
      ...vi.mocked(dao.claimExpired).mock.calls,
      ...vi.mocked(dao.completeExpiration).mock.calls,
    ]) {
      expect(call).toHaveLength(1);
    }
  });
});
