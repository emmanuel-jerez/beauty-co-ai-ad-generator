import * as Config from "effect/Config";
import type * as ConfigProvider from "effect/ConfigProvider";

import {
  envConfigProvider,
  processConfigProvider,
  readConfig,
} from "~/lib/env/config-source.server";
import { optionalParsed } from "~/lib/env/config-variable.server";
import {
  STORAGE_CONTENT_TYPES,
  storageContentTypeSchema,
  type StorageContentType,
} from "~/schemas/storage";

import {
  DEFAULT_STORAGE_QUARANTINE_TTL_HOURS,
  DEFAULT_STORAGE_UPLOAD_MAX_BYTES,
  type StoragePolicy,
} from "./storage-policy";

/**
 * What a deployment is allowed to say about uploads, read through the one seam.
 *
 * These three variables are non-sensitive — a size, a retention window, and a
 * subset of the formats the in-house processor supports — which is why they
 * live in `.env` locally and in ordinary Vercel environment variables when
 * deployed, and why they are not in `storage-env.server.ts`. That module holds
 * the Blob store's credentials, is deliberately uncached because its OIDC token
 * rotates per request, and has an entirely different reason to change.
 *
 * Reading them through `processConfigProvider()` is the point of this file
 * existing at all. The accessor used to sit in the browser-shared policy module
 * and read `process.env` directly, which meant it saw a hydrated `.env` only in
 * a process where something else had already read configuration. Every caller
 * happened to satisfy that, two of them for reasons no reader could see — an
 * object-literal property order in one route, and a cron route reading its
 * bearer secret before the processing consumer asked for the policy. Neither
 * would have failed loudly when it stopped being true: a deployment value set
 * in `.env` would simply have read as absent and the documented defaults would
 * have applied. The provider hydrates, so the ordering is now a property of the
 * only path to `process.env` rather than of anyone's import or field order.
 *
 * Uncached, like the Blob credentials beside it. The read builds a map and
 * evaluates three descriptors, and a cache would add a lifetime to reason about
 * for no gain the callers can measure.
 *
 * Do NOT import this file from client code. Vite's `.server.ts` suffix keeps it
 * out of the client bundle.
 */

const MILLISECONDS_PER_HOUR = 60 * 60 * 1_000;

const maximumUploadSizeInBytes: Config.Config<number> = optionalParsed({
  name: "STORAGE_UPLOAD_MAX_BYTES",
  requirement: "must be a positive integer",
  parse: positiveInteger,
  fallback: DEFAULT_STORAGE_UPLOAD_MAX_BYTES,
});

const quarantineTtlMs: Config.Config<number> = optionalParsed({
  name: "STORAGE_QUARANTINE_TTL_HOURS",
  requirement: "must be a positive integer number of hours",
  parse: (value: string) => {
    const hours: number | undefined = positiveInteger(value);
    return hours === undefined ? undefined : hours * MILLISECONDS_PER_HOUR;
  },
  fallback: DEFAULT_STORAGE_QUARANTINE_TTL_HOURS * MILLISECONDS_PER_HOUR,
});

/**
 * A deployment may narrow the processor's measured capability ceiling
 * (`STORAGE_CONTENT_TYPES`), never widen it: enabling a format the processor
 * cannot validate is a code change rather than an environment entry (product
 * brief §27.3).
 */
const allowedContentTypes: Config.Config<readonly StorageContentType[]> =
  optionalParsed({
    name: "STORAGE_ALLOWED_UPLOAD_CONTENT_TYPES",
    requirement: "must list only content types the in-house processor supports",
    parse: supportedContentTypes,
    fallback: STORAGE_CONTENT_TYPES,
  });

export const storagePolicyConfig: Config.Config<StoragePolicy> = Config.all({
  allowedContentTypes,
  maximumUploadSizeInBytes,
  quarantineTtlMs,
});

/**
 * Read the policy from a supplied provider. The seam a test uses to prove this
 * parser's behaviour without touching `process.env`.
 */
export function readStoragePolicy(
  provider: ConfigProvider.ConfigProvider,
): StoragePolicy {
  return readConfig(storagePolicyConfig, {
    provider,
    failure: (issues: string) =>
      `Invalid storage policy — ${issues}. These are non-sensitive deployment values: set them in .env locally, or in the Vercel project's environment variables when deployed.`,
  });
}

/**
 * Validate an env-like record against the policy. Pure (no `process.env`
 * access) so it can be unit-tested with crafted inputs.
 */
export function parseStoragePolicy(env: NodeJS.ProcessEnv): StoragePolicy {
  return readStoragePolicy(envConfigProvider(env));
}

/** The policy this deployment is running under. */
export function getStoragePolicy(): StoragePolicy {
  return readStoragePolicy(processConfigProvider());
}

/**
 * Accepts what `Number` accepts and nothing lossy: an operator who wrote a
 * fraction, a zero, a negative, or a word gets told which variable and what was
 * expected of it rather than a silently rounded limit.
 */
function positiveInteger(value: string): number | undefined {
  const parsed: number = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * A comma-separated subset, de-duplicated, in the order the deployment wrote
 * it. Any entry the shared schema rejects fails the whole variable: a list that
 * silently dropped what it did not recognize would accept a typo as a narrower
 * allowlist than the operator asked for. The result cannot come back empty —
 * splitting a string always yields at least one candidate, and a candidate that
 * is not a supported type rejects the variable instead.
 */
function supportedContentTypes(
  value: string,
): readonly StorageContentType[] | undefined {
  const parsed: StorageContentType[] = [];
  for (const candidate of value.split(",")) {
    const result = storageContentTypeSchema.safeParse(candidate.trim());
    if (!result.success) {
      return undefined;
    }
    if (!parsed.includes(result.data)) {
      parsed.push(result.data);
    }
  }
  return parsed;
}
