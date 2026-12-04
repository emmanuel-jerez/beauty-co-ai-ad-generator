import { Buffer } from "node:buffer";

import {
  BlobError,
  BlobNotFoundError,
  BlobRequestAbortedError,
  BlobServiceNotAvailable,
  BlobServiceRateLimited,
  BlobUnknownError,
  del,
  get,
  head,
  issueSignedToken,
  presignUrl,
  put,
  type HeadBlobResult,
  type IssuedSignedToken,
} from "@vercel/blob";
import * as Redacted from "effect/Redacted";

import { isTransportFailure } from "~/lib/net/transport-errors.server";

import {
  generatedOutputPathnameSchema,
  type GeneratedOutputPathname,
} from "~/schemas/generation";
import type { DerivativePathname } from "~/schemas/storage";

import type { BlobOidcCredentials } from "./storage-env.server";
import { STORAGE_PREFIXES } from "./storage-paths";
import type {
  BlobGateway,
  BlobReadGrant,
  GeneratedBlobGateway,
} from "./storage.types";
import {
  BlobGatewayError,
  type BlobGatewayFailureClassification,
} from "./blob-errors.server";

/**
 * Bind every Blob call to the OIDC values read for this request.
 *
 * The SDK also supports ambient discovery and a long-lived static token. This
 * boundary deliberately supports neither: callers construct it inside their
 * loader/action and every operation passes `oidcToken` plus `storeId`.
 *
 * The token arrives redacted and is unwrapped per call rather than once into a
 * closure variable. That is the narrowest place it can be a string: this module
 * is the only thing in the repository that needs the bytes, and no long-lived
 * copy of a credential the platform rotates per request exists anywhere.
 */
export function createBlobGateway(
  credentials: BlobOidcCredentials,
): BlobGateway & GeneratedBlobGateway {
  let readDelegation: Promise<IssuedSignedToken> | undefined;

  const authorization = (): {
    readonly oidcToken: string;
    readonly storeId: string;
  } => ({
    oidcToken: Redacted.value(credentials.oidcToken),
    storeId: credentials.storeId,
  });

  const headExact = (
    pathname: string,
    signal?: AbortSignal,
  ): Promise<HeadBlobResult> =>
    head(pathname, { ...authorization(), ...cancellation(signal) });

  const createReadGrant = async (
    pathname: DerivativePathname | GeneratedOutputPathname,
    validUntil?: number,
  ): Promise<BlobReadGrant> => {
    if (
      !pathname.startsWith(`${STORAGE_PREFIXES.previews}/`) &&
      !generatedOutputPathnameSchema.safeParse(pathname).success
    ) {
      // The one place in this repository that turns a pathname into a URL a
      // browser can fetch, so it is also the only place that can make product
      // brief §14's rule structural: a presigned URL may only ever point at
      // bytes this application re-encoded. The parameter type says the same
      // thing, and this says it again at runtime, because a brand is a parse
      // away from any string and a wrongly signed original is not a mistake
      // anyone gets to make twice.
      throw new Error(
        "Only a safe derivative or generated output may be granted a read URL.",
      );
    }
    // One store-wide delegation amortizes the control-plane call across a
    // gallery, but it stays inside this request-scoped gateway. Only the
    // concrete, exact-path URL leaves the server.
    readDelegation ??= issueSignedToken({
      ...authorization(),
      pathname: "*",
      operations: ["get"],
    });
    const token: IssuedSignedToken = await readDelegation;
    const expiresAt: number =
      validUntil === undefined
        ? token.validUntil
        : Math.min(validUntil, token.validUntil);
    const result = await presignUrl(token, {
      access: "private",
      operation: "get",
      pathname,
      validUntil: expiresAt,
    });
    return { url: result.presignedUrl, validUntil: expiresAt };
  };

  return {
    issueUploadToken(input): Promise<IssuedSignedToken> {
      return issueSignedToken({
        ...authorization(),
        pathname: input.pathname,
        operations: ["put"],
        validUntil: input.validUntil,
        allowedContentTypes: [input.contentType],
        maximumSizeInBytes: input.maximumSizeInBytes,
      });
    },

    createReadGrant,

    async head(pathname): Promise<HeadBlobResult> {
      return headExact(pathname);
    },

    async headIfExists(pathname, signal): Promise<HeadBlobResult | null> {
      try {
        return await headExact(pathname, signal);
      } catch (error: unknown) {
        if (error instanceof BlobNotFoundError) {
          return null;
        }
        if (error instanceof BlobError) {
          throw expiryGatewayError(error, "head-if-exists");
        }
        throw error;
      }
    },

    /**
     * Read an object's bytes server-side, minting nothing.
     *
     * `get` authorizes with the same OIDC pair every other operation here uses
     * and streams the body back, so no signed URL for an original is created at
     * any point. That is what makes product brief §14's rule — a presigned URL
     * may only ever point at bytes this application re-encoded — structural
     * rather than a matter of discipline: the only thing in this module that
     * mints one is `createReadGrant`, and no original path reaches it.
     *
     * `useCache: false` because the object was written moments ago and is read
     * exactly once, to be hashed. A cached copy is the one thing that must not
     * answer here.
     */
    async readBytes(pathname, maximumBytes, signal): Promise<Uint8Array> {
      if (pathname === "") {
        // The only input to `get` that varies, and the only argument mistake it
        // could report. Checked here so that every `BlobError` it throws below
        // is known to be a response from the store rather than a mistake in
        // this repository — which is what makes the classification safe.
        throw new Error("A stored object cannot be read without a pathname.");
      }

      try {
        const result = await get(pathname, {
          ...authorization(),
          ...cancellation(signal),
          access: "private",
          useCache: false,
        });
        if (result === null || result.statusCode !== 200) {
          // `null` is an absent object; a 304 needs a conditional header this
          // call does not send, so either answer means there are no bytes here.
          throw new BlobGatewayError({
            classification: "terminal",
            operation: "read",
            message: "The stored object could not be read.",
          });
        }
        // A cheap first refusal, so an object far over the limit is not
        // downloaded to find out. It is only the response's `content-length`,
        // though, so it is a claim rather than the enforcement.
        if (result.blob.size > maximumBytes) {
          throw oversizedRead();
        }

        const bytes = new Uint8Array(
          await new Response(result.stream).arrayBuffer(),
        );
        // This is the enforcement: the buffer actually being held in memory,
        // whatever any header said about it.
        if (bytes.byteLength > maximumBytes) {
          throw oversizedRead();
        }
        return bytes;
      } catch (error: unknown) {
        if (error instanceof BlobGatewayError) throw error;
        if (error instanceof BlobError) {
          throw new BlobGatewayError({
            classification: classifyReadFailure(error),
            operation: "read",
            message: "Private Blob storage could not be read.",
          });
        }
        if (isTransportFailure(error)) {
          // `get` performs no retry of its own, so a dropped connection or a
          // body that ends mid-download arrives here raw. Either is one more
          // attempt at one object, not a defect that fails a whole sweep.
          throw new BlobGatewayError({
            classification: "transient",
            operation: "read",
            message: "Private Blob storage could not be read.",
          });
        }
        throw error;
      }
    },

    async writeBytes(input, signal): Promise<void> {
      // `put` takes a Node body rather than a bare view. This wraps the same
      // memory rather than copying a preview's worth of bytes to satisfy a type.
      const body: Buffer = Buffer.from(
        input.bytes.buffer,
        input.bytes.byteOffset,
        input.bytes.byteLength,
      );
      try {
        await put(input.pathname, body, {
          ...authorization(),
          ...cancellation(signal),
          access: "private",
          contentType: input.contentType,
          // The pathname is the derivative's identity, computed from the asset
          // and the rendition, so a random suffix would only make the object
          // unfindable.
          addRandomSuffix: false,
          // The deliberate opt-in §14 asks for. A derivative is a deterministic
          // re-encoding of one immutable original, so a reprocessing run
          // rewrites the same bytes at the same pathname; that is idempotence,
          // not the overwriting of a generated output §12 forbids, which is why
          // it is spelled out here rather than left to a default.
          allowOverwrite: true,
        });
      } catch (error: unknown) {
        if (error instanceof BlobError) {
          throw processingGatewayError(error, "write");
        }
        if (isTransportFailure(error)) {
          // The SDK retries a dropped connection itself and then rethrows the
          // raw `fetch` rejection rather than one of its own error types. Left
          // unrecognized it would reach the caller as a defect and fail a whole
          // scheduled sweep, where what actually happened is worth one more
          // attempt at one object.
          throw new BlobGatewayError({
            classification: "transient",
            operation: "write",
            message:
              "Private Blob storage could not complete a processing operation.",
          });
        }
        throw error;
      }
    },

    async writeGeneratedBytes(input, signal): Promise<void> {
      if (!generatedOutputPathnameSchema.safeParse(input.pathname).success) {
        throw new Error("Generated bytes require a generated output pathname.");
      }
      const body: Buffer = Buffer.from(
        input.bytes.buffer,
        input.bytes.byteOffset,
        input.bytes.byteLength,
      );
      try {
        await put(input.pathname, body, {
          ...authorization(),
          ...cancellation(signal),
          access: "private",
          contentType: input.contentType,
          addRandomSuffix: false,
          // Generated versions are immutable. A retry must reconcile the
          // exact object; it never receives permission to replace it.
          allowOverwrite: false,
        });
      } catch (error: unknown) {
        if (error instanceof BlobError) {
          throw processingGatewayError(error, "write");
        }
        if (isTransportFailure(error)) {
          throw new BlobGatewayError({
            classification: "transient",
            operation: "write",
            message: "Private Blob storage could not persist generated output.",
          });
        }
        throw error;
      }
    },

    async delete(pathname, etag, signal): Promise<void> {
      try {
        await del(pathname, {
          ...authorization(),
          ...cancellation(signal),
          ...(etag === null ? {} : { ifMatch: etag }),
        });
      } catch (error: unknown) {
        // A database commit can fail after Blob accepted the delete. Treating
        // the retry's missing object as success lets the next claim finish the
        // terminal state and audit event without weakening ETag protection on
        // an object that still exists.
        if (!(error instanceof BlobNotFoundError)) {
          if (error instanceof BlobError) {
            throw expiryGatewayError(error, "delete");
          }
          throw error;
        }
      }
    },
  };
}

/**
 * The abort signal as SDK options, or nothing.
 *
 * Spread rather than assigned because `exactOptionalPropertyTypes` makes
 * `abortSignal: undefined` a different thing from an absent `abortSignal`, and
 * the callers that have no fiber to be interrupted pass nothing at all.
 *
 * Every operation below reaches the store through the SDK's shared request
 * layer, which retries an unavailable or rate-limited store up to ten times
 * with doubling backoff — over a quarter of an hour of waiting, against cron
 * budgets of one and five minutes. Handing the signal down is what lets a
 * caller's own deadline end that ladder, and an aborted request surfaces as
 * `BlobRequestAbortedError`, which `isTransientBlobFailure` already reads as
 * worth another attempt.
 */
function cancellation(signal: AbortSignal | undefined): {
  readonly abortSignal?: AbortSignal;
} {
  return signal === undefined ? {} : { abortSignal: signal };
}

function oversizedRead(): BlobGatewayError {
  return new BlobGatewayError({
    classification: "terminal",
    operation: "read",
    message: "The stored object is larger than this operation accepts.",
  });
}

function expiryGatewayError(
  error: BlobError,
  operation: "head-if-exists" | "delete",
): BlobGatewayError {
  return new BlobGatewayError({
    classification: isTransientBlobFailure(error) ? "transient" : "terminal",
    operation,
    message: "Private Blob storage could not complete an expiry operation.",
  });
}

/**
 * How a failed read is classified.
 *
 * `get` is the one operation in this SDK that does not go through its typed
 * error mapping. Everything else — `put`, `head`, `del`, the token helpers —
 * shares a request layer that turns a 503 into `BlobServiceNotAvailable` and a
 * 429 into `BlobServiceRateLimited`, and retries both internally. `get` calls
 * fetch directly, retries nothing, and throws a bare `BlobError` with the status
 * only in its message. So the status is read from there, and the outbox's
 * persisted retry is the only retry this path gets.
 *
 * An unparseable message still classifies as transient rather than falling
 * through as unrecognized, and that is deliberate: the argument mistakes `get`
 * can report are ruled out before the call, so what is left is a response from
 * the store. Guessing terminal would mean a briefly unavailable store
 * permanently refusing an upload, which is the outcome this pipeline exists to
 * avoid.
 */
function classifyReadFailure(
  error: BlobError,
): BlobGatewayFailureClassification {
  if (isTransientBlobFailure(error)) return "transient";
  const status = Number(
    /Failed to fetch blob: (\d{3})\b/u.exec(error.message)?.[1],
  );
  if (!Number.isFinite(status)) return "transient";
  return status === 408 || status === 429 || status >= 500
    ? "transient"
    : "terminal";
}

function processingGatewayError(
  error: BlobError,
  operation: "read" | "write",
): BlobGatewayError {
  return new BlobGatewayError({
    classification: isTransientBlobFailure(error) ? "transient" : "terminal",
    operation,
    message: "Private Blob storage could not complete a processing operation.",
  });
}

function isTransientBlobFailure(error: BlobError): boolean {
  return (
    error instanceof BlobServiceNotAvailable ||
    error instanceof BlobServiceRateLimited ||
    error instanceof BlobRequestAbortedError ||
    error instanceof BlobUnknownError
  );
}
