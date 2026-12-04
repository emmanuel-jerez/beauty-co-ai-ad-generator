import { inspect } from "node:util";

import * as Redacted from "effect/Redacted";
import { describe, expect, it } from "vitest";

import { readConfig } from "~/lib/env/config-source.server";

import type { BlobOidcCredentials } from "./storage-env.server";
import {
  blobOidcConfig,
  blobOidcConfigProvider,
  getBlobOidcCredentials,
  parseBlobOidcCredentials,
  parseBlobWebhookPublicKey,
} from "./storage-env.server";

const CONFIGURED = {
  VERCEL_OIDC_TOKEN: "short-lived-oidc-value",
  BLOB_STORE_ID: "store_example",
  BLOB_WEBHOOK_PUBLIC_KEY: "public-key-value",
};

describe("storage request environment", () => {
  it("returns the OIDC pair callers must pass explicitly", () => {
    const credentials = parseBlobOidcCredentials(CONFIGURED);

    expect(Redacted.value(credentials.oidcToken)).toBe(
      CONFIGURED.VERCEL_OIDC_TOKEN,
    );
    expect(credentials.storeId).toBe(CONFIGURED.BLOB_STORE_ID);
    expect(Redacted.value(parseBlobWebhookPublicKey(CONFIGURED))).toBe(
      CONFIGURED.BLOB_WEBHOOK_PUBLIC_KEY,
    );
  });

  it.each(["VERCEL_OIDC_TOKEN", "BLOB_STORE_ID"])(
    "fails loudly when %s is absent",
    (name) => {
      const env: NodeJS.ProcessEnv = { ...CONFIGURED };
      delete env[name];
      expect(() => parseBlobOidcCredentials(env)).toThrow(name);
    },
  );

  it("refuses the static read-write fallback even when OIDC is valid", () => {
    const staticToken = "do-not-echo-this-static-token";
    expect(() =>
      parseBlobOidcCredentials({
        ...CONFIGURED,
        BLOB_READ_WRITE_TOKEN: staticToken,
      }),
    ).toThrow(/refuses BLOB_READ_WRITE_TOKEN/u);

    try {
      parseBlobOidcCredentials({
        ...CONFIGURED,
        BLOB_READ_WRITE_TOKEN: staticToken,
      });
    } catch (error: unknown) {
      expect(String(error)).not.toContain(staticToken);
    }
  });

  it("refuses the static fallback when reading the webhook key too", () => {
    // Both entry points share the refusal, so neither is a way around it.
    expect(() =>
      parseBlobWebhookPublicKey({
        ...CONFIGURED,
        BLOB_READ_WRITE_TOKEN: "static",
      }),
    ).toThrow(/refuses BLOB_READ_WRITE_TOKEN/u);
  });

  it("holds both credentials unprintable", () => {
    const credentials = parseBlobOidcCredentials(CONFIGURED);

    expect(String(credentials.oidcToken)).toBe("<redacted>");
    expect(JSON.stringify(credentials)).not.toContain(
      CONFIGURED.VERCEL_OIDC_TOKEN,
    );
    expect(inspect(credentials, { depth: 5 })).not.toContain(
      CONFIGURED.VERCEL_OIDC_TOKEN,
    );
    // The webhook key is an Ed25519 *public* key, so this is a uniform-handling
    // rule rather than a secret: the storage boundary keeps every credential
    // unprintable so nobody has to remember which one is the exception.
    expect(String(parseBlobWebhookPublicKey(CONFIGURED))).toBe("<redacted>");
    // The store identifier names a store and authorizes nothing, so it stays
    // readable — a redacted value in a log line nobody can act on is worse.
    expect(credentials.storeId).toBe(CONFIGURED.BLOB_STORE_ID);
  });
});

describe("getBlobOidcCredentials", () => {
  it("re-reads the token every call, because the platform rotates it", () => {
    // Vercel injects the OIDC token into request scope. A cached read — a
    // module singleton, a Layer, anything that outlives the request — would
    // eventually authorize a call with a credential the platform has retired.
    const previous: Record<string, string | undefined> = {
      VERCEL_OIDC_TOKEN: process.env["VERCEL_OIDC_TOKEN"],
      BLOB_STORE_ID: process.env["BLOB_STORE_ID"],
      BLOB_READ_WRITE_TOKEN: process.env["BLOB_READ_WRITE_TOKEN"],
    };
    delete process.env["BLOB_READ_WRITE_TOKEN"];
    process.env["BLOB_STORE_ID"] = CONFIGURED.BLOB_STORE_ID;
    try {
      process.env["VERCEL_OIDC_TOKEN"] = "first-request-token";
      expect(Redacted.value(getBlobOidcCredentials().oidcToken)).toBe(
        "first-request-token",
      );

      process.env["VERCEL_OIDC_TOKEN"] = "second-request-token";
      expect(Redacted.value(getBlobOidcCredentials().oidcToken)).toBe(
        "second-request-token",
      );
    } finally {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
  });

  it("reads the token the request carried, not the process environment", () => {
    // The regression this file exists to prevent. A deployed Vercel Function
    // never has VERCEL_OIDC_TOKEN in its environment: the platform delivers
    // the same credential as a request header instead. Reading only the
    // variable is why every deployed storage call failed while every local
    // one worked.
    const restore = withRequestHeaders({
      "x-vercel-oidc-token": "token-from-the-request",
    });
    const previous: Record<string, string | undefined> = {
      VERCEL_OIDC_TOKEN: process.env["VERCEL_OIDC_TOKEN"],
      BLOB_STORE_ID: process.env["BLOB_STORE_ID"],
      BLOB_READ_WRITE_TOKEN: process.env["BLOB_READ_WRITE_TOKEN"],
    };
    delete process.env["BLOB_READ_WRITE_TOKEN"];
    delete process.env["VERCEL_OIDC_TOKEN"];
    process.env["BLOB_STORE_ID"] = CONFIGURED.BLOB_STORE_ID;
    try {
      expect(Redacted.value(getBlobOidcCredentials().oidcToken)).toBe(
        "token-from-the-request",
      );
    } finally {
      restore();
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
  });

  it("reports the missing variable when neither source has a token", () => {
    // `getVercelOidcTokenSync` throws its own message when it finds nothing,
    // and that message is not the one an operator should read. The config owns
    // the failure, so an unresolved token has to arrive here as "no overlay"
    // rather than as an exception escaping the boundary.
    const previous: Record<string, string | undefined> = {
      VERCEL_OIDC_TOKEN: process.env["VERCEL_OIDC_TOKEN"],
      BLOB_STORE_ID: process.env["BLOB_STORE_ID"],
      BLOB_READ_WRITE_TOKEN: process.env["BLOB_READ_WRITE_TOKEN"],
    };
    delete process.env["BLOB_READ_WRITE_TOKEN"];
    delete process.env["VERCEL_OIDC_TOKEN"];
    process.env["BLOB_STORE_ID"] = CONFIGURED.BLOB_STORE_ID;
    try {
      expect(() => getBlobOidcCredentials()).toThrow(
        /VERCEL_OIDC_TOKEN.*See docs\/secrets\.md/su,
      );
    } finally {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
  });

  it("prefers the request's token over one left in the environment", () => {
    // Real on a developer machine: an env-pulled token sitting in `.env` while
    // the server handles a request carrying a fresher one. The platform's
    // per-request issue is the authority, and this pins that the precedence is
    // whatever `@vercel/oidc` decides rather than something restated here.
    const restore = withRequestHeaders({
      "x-vercel-oidc-token": "token-from-the-request",
    });
    const previous: Record<string, string | undefined> = {
      VERCEL_OIDC_TOKEN: process.env["VERCEL_OIDC_TOKEN"],
      BLOB_STORE_ID: process.env["BLOB_STORE_ID"],
      BLOB_READ_WRITE_TOKEN: process.env["BLOB_READ_WRITE_TOKEN"],
    };
    delete process.env["BLOB_READ_WRITE_TOKEN"];
    process.env["VERCEL_OIDC_TOKEN"] = "token-left-in-the-environment";
    process.env["BLOB_STORE_ID"] = CONFIGURED.BLOB_STORE_ID;
    try {
      expect(Redacted.value(getBlobOidcCredentials().oidcToken)).toBe(
        "token-from-the-request",
      );
    } finally {
      restore();
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
  });
});

/**
 * Populate the platform's request context the way a Vercel Function runtime
 * does, and hand back the undo. The symbol and the shape are `@vercel/oidc`'s
 * contract, which is exactly what these tests are pinning.
 */
function withRequestHeaders(headers: Record<string, string>): () => void {
  const symbol: symbol = Symbol.for("@vercel/request-context");
  const had: boolean = Reflect.has(globalThis, symbol);
  const previous: unknown = Reflect.get(globalThis, symbol);
  Reflect.set(globalThis, symbol, { get: () => ({ headers }) });
  return () => {
    if (had) {
      Reflect.set(globalThis, symbol, previous);
    } else {
      Reflect.deleteProperty(globalThis, symbol);
    }
  };
}

describe("blobOidcConfigProvider", () => {
  /**
   * Load the config the deployed reader loads, with the process environment
   * set to `env` for the duration and the request having carried `token`.
   * Every name the config touches is managed here, including the refused
   * static credential, so a variable that happens to be set in the test
   * runner's own environment cannot decide the outcome.
   */
  function read(
    token: string | undefined,
    env: NodeJS.ProcessEnv,
  ): BlobOidcCredentials {
    const managed: ReadonlyArray<string> = [
      "VERCEL_OIDC_TOKEN",
      "BLOB_STORE_ID",
      "BLOB_READ_WRITE_TOKEN",
    ];
    const previous: Record<string, string | undefined> = {};
    for (const name of managed) {
      previous[name] = process.env[name];
      const value: string | undefined = env[name];
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    try {
      return readConfig(blobOidcConfig, {
        provider: blobOidcConfigProvider(token),
        failure: (issues: string) => issues,
      });
    } finally {
      for (const name of managed) {
        const value: string | undefined = previous[name];
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
  }

  it("supplies a token the process environment does not have", () => {
    // The deployed case: the platform issued the credential to the request and
    // left the environment without it.
    const credentials = read("from-request", {
      BLOB_STORE_ID: CONFIGURED.BLOB_STORE_ID,
    });

    expect(Redacted.value(credentials.oidcToken)).toBe("from-request");
  });

  it("falls through to the environment when the request carried none", () => {
    // The local path: `vercel env pull` writes the variable and no header
    // exists. An unresolved token is not a failure here.
    const credentials = read(undefined, {
      VERCEL_OIDC_TOKEN: "from-environment",
      BLOB_STORE_ID: CONFIGURED.BLOB_STORE_ID,
    });

    expect(Redacted.value(credentials.oidcToken)).toBe("from-environment");
  });

  it("still reads the rest of the config from the environment", () => {
    // The overlay supplies one value; the store id beside it is genuinely
    // environmental, and layering must not hide it.
    const credentials = read("from-request", {
      BLOB_STORE_ID: CONFIGURED.BLOB_STORE_ID,
    });

    expect(credentials.storeId).toBe(CONFIGURED.BLOB_STORE_ID);
  });

  it("keeps refusing the static credential on the request-carried path", () => {
    // The refusal is a property of the config, not of one provider, so the
    // new lookup may not become a way around it.
    expect(() =>
      read("from-request", {
        BLOB_STORE_ID: CONFIGURED.BLOB_STORE_ID,
        BLOB_READ_WRITE_TOKEN: "static",
      }),
    ).toThrow(/refuses BLOB_READ_WRITE_TOKEN/u);
  });
});
