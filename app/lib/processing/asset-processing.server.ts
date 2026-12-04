import { and, eq } from "drizzle-orm";

import { recordAuditEvent } from "~/lib/audit/audit.server";
import type { Database, DatabaseTransaction } from "~/lib/db/client.server";
import type { Asset } from "~/lib/db/db.types";
import { assetDerivatives, assets, blobUploadIntents } from "~/lib/db/schema";
import {
  canTransitionAssetProcessingStatus,
  type AssetProcessingStatus,
} from "~/schemas/asset";
import type { QuarantinePathname } from "~/schemas/storage";

import type {
  AssetProcessingDao,
  ClaimAssetForProcessingResult,
  RecordProcessedAssetInput,
  RecordProcessingOutcomeResult,
  RecordRejectedAssetInput,
} from "./processing.types";

/**
 * The three writes asset processing performs, and the transactions around them.
 *
 * Each one is a state transition guarded on the status it expects to find, taken
 * under a row lock, and committed together with its audit record — which is what
 * makes a replayed event, a concurrent expiry sweep, and a killed invocation all
 * survivable without anything in between them. The guarantees that only a real
 * Postgres can demonstrate live in `asset-processing.db.test.ts`.
 */

function firstRow<T>(rows: readonly T[], operation: string): T {
  const row: T | undefined = rows[0];
  if (row === undefined) {
    throw new Error(`Asset processing ${operation} returned no row.`);
  }
  return row;
}

/**
 * Lock the asset and report what state it is in.
 *
 * `FOR UPDATE` on the asset row, then a separate read of its upload intent,
 * rather than one locking join: `FOR UPDATE OF` across an outer join is exactly
 * the kind of SQL that works until the query shape changes slightly, and the
 * intent is read-only here.
 */
async function lockedStatus(
  tx: DatabaseTransaction,
  assetId: string,
  operation: string,
): Promise<AssetProcessingStatus> {
  const rows: Array<{ processingStatus: Asset["processingStatus"] }> = await tx
    .select({ processingStatus: assets.processingStatus })
    .from(assets)
    .where(eq(assets.id, assetId))
    .limit(1)
    .for("update");
  return firstRow(rows, operation).processingStatus;
}

async function lockedAsset(
  tx: DatabaseTransaction,
  assetId: string,
  operation: string,
): Promise<Pick<Asset, "processingStatus" | "purpose">> {
  const rows = await tx
    .select({
      processingStatus: assets.processingStatus,
      purpose: assets.purpose,
    })
    .from(assets)
    .where(eq(assets.id, assetId))
    .limit(1)
    .for("update");
  return firstRow(rows, operation);
}

export function createAssetProcessingDao(db: Database): AssetProcessingDao {
  return {
    async claimForProcessing(input): Promise<ClaimAssetForProcessingResult> {
      return db.transaction(async (tx) => {
        const rows: Array<{
          processingStatus: Asset["processingStatus"];
          contentType: Asset["contentType"];
        }> = await tx
          .select({
            processingStatus: assets.processingStatus,
            contentType: assets.contentType,
          })
          .from(assets)
          .where(eq(assets.id, input.assetId))
          .limit(1)
          .for("update");
        const asset = rows[0];
        if (asset === undefined) {
          // Not an exception: the event names a row that is not there, and the
          // caller turns that into a terminal outcome rather than five attempts
          // at the same absence.
          return { status: "not-found" };
        }

        if (
          asset.processingStatus === "ready" ||
          asset.processingStatus === "rejected"
        ) {
          return {
            status: "already-terminal",
            processingStatus: asset.processingStatus,
          };
        }
        if (
          asset.processingStatus !== "quarantined" &&
          asset.processingStatus !== "processing"
        ) {
          // `uploading`: the completion callback has not landed, and the event
          // that starts processing is committed in the same transaction as that
          // transition — so seeing this means something this application
          // believed is false.
          return {
            status: "not-claimable",
            processingStatus: asset.processingStatus,
            detail: "unexpected-state",
          };
        }

        const intents: Array<{ pathname: QuarantinePathname }> = await tx
          .select({ pathname: blobUploadIntents.pathname })
          .from(blobUploadIntents)
          .where(eq(blobUploadIntents.assetId, input.assetId))
          .limit(1);
        const intent = intents[0];
        if (intent === undefined) {
          // The pathname is the only thing processing cannot derive for itself
          // and must not guess: it is the recorded, server-generated location
          // the bytes actually went to (invariant 7).
          return {
            status: "not-claimable",
            processingStatus: asset.processingStatus,
            detail: "no-upload-intent",
          };
        }

        // An asset already `processing` is a retried event picking up work a
        // killed invocation started: claimed again, but not transitioned or
        // audited a second time, because the transition already happened.
        if (asset.processingStatus === "quarantined") {
          await tx
            .update(assets)
            .set({ processingStatus: "processing" })
            .where(
              and(
                eq(assets.id, input.assetId),
                eq(assets.processingStatus, "quarantined"),
              ),
            );
          await recordAuditEvent(tx, {
            actor: { kind: "system" },
            action: "asset.processing.started",
            targetType: "asset",
            targetId: input.assetId,
            metadata: { from: "quarantined", to: "processing" },
          });
        }

        return {
          status: "claimed",
          work: {
            assetId: input.assetId,
            pathname: intent.pathname,
            contentType: asset.contentType,
          },
        };
      });
    },

    async recordProcessed(
      input: RecordProcessedAssetInput,
    ): Promise<RecordProcessingOutcomeResult> {
      return db.transaction(async (tx) => {
        const asset = await lockedAsset(tx, input.assetId, "ready lookup");
        const current: AssetProcessingStatus = asset.processingStatus;
        if (current !== "processing") {
          // An expiry sweep can reject an asset whose quarantine window closed
          // while a sandbox was still working on it. That decision wins: the
          // original it was processing has been deleted.
          return { recorded: false, processingStatus: current };
        }

        await tx
          .update(assets)
          .set({
            processingStatus: "ready",
            // Only an upload that declared Library intent may enter the human
            // review queue. A workflow input passes the same untrusted-file
            // processing boundary but remains non-reference temporary data.
            referenceStatus:
              asset.purpose === "library_reference" ? "candidate" : "none",
            checksumSha256: input.checksumSha256,
            pixelWidth: input.pixelWidth,
            pixelHeight: input.pixelHeight,
            // The decoder measured the bytes it actually read, which outranks
            // whatever the upload callback recorded from a header.
            sizeInBytes: input.sizeInBytes,
          })
          .where(eq(assets.id, input.assetId));

        for (const derivative of input.derivatives) {
          // A reprocessing run recomputes the same rendition, so the row is
          // upserted on (asset, kind) — the uniqueness that makes a retry
          // idempotent rather than a constraint violation.
          await tx
            .insert(assetDerivatives)
            .values({
              assetId: input.assetId,
              kind: derivative.kind,
              pathname: derivative.pathname,
              contentType: derivative.contentType,
              pixelWidth: derivative.pixelWidth,
              pixelHeight: derivative.pixelHeight,
              sizeInBytes: derivative.sizeInBytes,
              checksumSha256: derivative.checksumSha256,
            })
            .onConflictDoUpdate({
              target: [assetDerivatives.assetId, assetDerivatives.kind],
              set: {
                pathname: derivative.pathname,
                contentType: derivative.contentType,
                pixelWidth: derivative.pixelWidth,
                pixelHeight: derivative.pixelHeight,
                sizeInBytes: derivative.sizeInBytes,
                checksumSha256: derivative.checksumSha256,
              },
            });
        }

        await recordAuditEvent(tx, {
          actor: { kind: "system" },
          action: "asset.ready",
          targetType: "asset",
          targetId: input.assetId,
          metadata: {
            from: "processing",
            to: "ready",
            checksumSha256: input.checksumSha256,
            pixelWidth: input.pixelWidth,
            pixelHeight: input.pixelHeight,
            derivatives: input.derivatives.map((one) => one.kind),
            purpose: asset.purpose,
          },
        });
        if (asset.purpose === "library_reference") {
          await recordAuditEvent(tx, {
            actor: { kind: "system" },
            action: "library.reference.review_requested",
            targetType: "asset",
            targetId: input.assetId,
            metadata: { from: "none", to: "candidate" },
          });
        }
        return { recorded: true };
      });
    },

    async recordRejected(
      input: RecordRejectedAssetInput,
    ): Promise<RecordProcessingOutcomeResult> {
      return db.transaction(async (tx) => {
        const current: AssetProcessingStatus = await lockedStatus(
          tx,
          input.assetId,
          "rejection lookup",
        );
        if (!canTransitionAssetProcessingStatus(current, "rejected")) {
          return { recorded: false, processingStatus: current };
        }

        await tx
          .update(assets)
          .set({
            processingStatus: "rejected",
            processingRejectionReason: input.reason,
          })
          .where(eq(assets.id, input.assetId));

        await recordAuditEvent(tx, {
          actor: { kind: "system" },
          action: "asset.rejected",
          targetType: "asset",
          targetId: input.assetId,
          metadata: {
            from: current,
            to: "rejected",
            reason: input.reason,
            reasonKey: input.reasonKey,
          },
        });
        return { recorded: true };
      });
    },
  };
}
