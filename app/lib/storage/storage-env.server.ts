import { getVercelOidcTokenSync } from "@vercel/oidc";
import * as Config from "effect/Config";
import type * as ConfigProvider from "effect/ConfigProvider";
import type * as Redacted from "effect/Redacted";

import {
  envConfigProvider,
  processConfigProvider,
  readConfig,
  requestScopedConfigProvider,
} from "~/lib/env/config-source.server";
import {
  nonBlank,
  refusedVariable,
  requiredSecret,
  requiredString,
} from "~/lib/env/config-variable.server";

/**
 * What the private Blob store needs, and the one credential it refuses.
 *
 * Everything here is `Redacted` except the store identifier, which names a
 * store rather than authorizing anything. The Ed25519 webhook key is public by
 * construction, and it is still held redacted: it is a verification credential,
 * and a boundary where every credential is unprintable needs no exception for
 * anyone to remember. `blob.server.ts` and the upload protocol handler are the
 * only places that unwrap either value.
 *
 * Do NOT import this file from client code. Vite's `.server.ts` suffix keeps it
 * out of the client bundle.
 */

export interface BlobOidcCredentials {
  readonly oidcToken: Redacted.Redacted<string>;
  /** Names a store; not a credential, so it stays readable. */
  readonly storeId: string;
}

/**
 * Storage uses OIDC only. `BLOB_READ_WRITE_TOKEN` is the SDK's long-lived
 * static fallback, and a project that has one set can have an ambient
 * credential picked up by a call that meant to pass a short-lived one. Refusing
 * the variable outright is what keeps "every operation is explicitly
 * authorized" true rather than merely intended.
 */
const refusedStaticCredential = refusedVariable(
  "BLOB_READ_WRITE_TOKEN",
  "storage refuses BLOB_READ_WRITE_TOKEN: every operation is authorized with a request-scoped OIDC token, so remove the long-lived read-write fallback from the Vercel project",
);

export const blobOidcConfig: Config.Config<BlobOidcCredentials> = Config.map(
  Config.all({
    refused: refusedStaticCredential,
    oidcToken: requiredSecret({
      name: "VERCEL_OIDC_TOKEN",
      requirements: [nonBlank("must be the request-scoped Vercel OIDC token")],
    }),
    storeId: requiredString({
      name: "BLOB_STORE_ID",
      requirements: [nonBlank("must be the Blob store identifier")],
    }),
  }),
  (loaded) => ({ oidcToken: loaded.oidcToken, storeId: loaded.storeId }),
);

export const blobWebhookPublicKeyConfig: Config.Config<
  Redacted.Redacted<string>
> = Config.map(
  Config.all({
    refused: refusedStaticCredential,
    publicKey: requiredSecret({
      name: "BLOB_WEBHOOK_PUBLIC_KEY",
      requirements: [nonBlank("must be the Blob webhook's Ed25519 public key")],
    }),
  }),
  (loaded) => loaded.publicKey,
);

function readStorageConfig<A>(
  config: Config.Config<A>,
  provider: ConfigProvider.ConfigProvider,
): A {
  return readConfig(config, {
    provider,
    failure: (issues: string) =>
      `Invalid storage environment — ${issues}. See docs/secrets.md.`,
  });
}

/**
 * Read the short-lived credential inside one request.
 *
 * Deliberately uncached: Vercel injects the OIDC token into request scope and
 * rotates it. Every SDK call receives both values explicitly, so the SDK can
 * never fall back to ambient `BLOB_READ_WRITE_TOKEN` discovery. Nothing here
 * may become a Layer, a module cache, or any other holder that outlives the
 * request — a rotated token this process kept would authorize a call with a
 * credential the platform has already retired.
 *
 * This entry point reads whatever environment record it is handed, which is
 * what makes the parser testable. `getBlobOidcCredentials` below is the one a
 * served request uses, and it looks somewhere this one cannot.
 */
export function parseBlobOidcCredentials(
  env: NodeJS.ProcessEnv,
): BlobOidcCredentials {
  return readStorageConfig(blobOidcConfig, envConfigProvider(env));
}

/**
 * Where the platform actually puts the OIDC token, which is not one place.
 *
 * In a deployed Vercel Function the token arrives on the request, as a header,
 * and `process.env.VERCEL_OIDC_TOKEN` is never set — the two are the same
 * credential delivered differently, and the request is the only delivery a
 * deployment gets. Locally the reverse holds: `vercel env pull` writes the
 * variable and no header exists. Reading only the variable therefore works on
 * a developer machine and fails in every deployment, which is precisely how
 * this went unnoticed until a preview upload asked for it.
 *
 * Which header, and how a handler reaches the request it is serving, are the
 * platform's contract rather than ours. So this does not re-implement the
 * lookup: `getVercelOidcTokenSync` is `@vercel/oidc`'s own, and it is the
 * function `@vercel/blob` and `@vercel/sandbox` reach through when they resolve
 * a token for themselves. Naming the header here instead would be a second
 * reader of the same contract, free to fall out of step with the SDKs on an
 * upgrade — and silently, because the symptom is the one just fixed: a
 * deployment that reports the variable unset.
 *
 * It throws rather than returning nothing when neither source has a token. That
 * is not this boundary's error to raise: the config below owns the message an
 * operator reads, so an absent token becomes "no overlay" and the ordinary
 * required-variable failure follows.
 */
function resolvedOidcToken(): string | undefined {
  try {
    return getVercelOidcTokenSync();
  } catch {
    return undefined;
  }
}

/**
 * Exported for tests: the provider a deployed read composes, given whatever
 * token the request carried. Without one it falls through to the environment,
 * which is the local path rather than a failure.
 */
export function blobOidcConfigProvider(
  token: string | undefined,
): ConfigProvider.ConfigProvider {
  return token === undefined
    ? processConfigProvider()
    : requestScopedConfigProvider({ VERCEL_OIDC_TOKEN: token });
}

export function getBlobOidcCredentials(): BlobOidcCredentials {
  return readStorageConfig(
    blobOidcConfig,
    blobOidcConfigProvider(resolvedOidcToken()),
  );
}

export function parseBlobWebhookPublicKey(
  env: NodeJS.ProcessEnv,
): Redacted.Redacted<string> {
  return readStorageConfig(blobWebhookPublicKeyConfig, envConfigProvider(env));
}

export function getBlobWebhookPublicKey(): Redacted.Redacted<string> {
  return readStorageConfig(blobWebhookPublicKeyConfig, processConfigProvider());
}
