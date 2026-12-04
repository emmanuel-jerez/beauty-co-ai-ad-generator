import { inspect } from "node:util";

import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vitest";

import { UnexpectedBoundaryError } from "~/lib/effect/execution-boundary.server";

import {
  envConfigProvider,
  processConfigProvider,
  readConfig,
  requestScopedConfigProvider,
} from "./config-source.server";
import { requiredString } from "./config-variable.server";

/**
 * The provider seam and the failure contract, tested apart from any particular
 * variable. What is asserted here is what every configuration module in the
 * repository inherits: a substitutable source, one error listing every issue,
 * and nothing in that error but names and reasons.
 */

const NAME: Config.Config<string> = requiredString({
  name: "NAME",
  requirements: [
    {
      requirement: "must be lowercase",
      accepts: (v: string) => v === v.toLowerCase(),
    },
  ],
});

function failure(issues: string): string {
  return `Invalid test environment — ${issues}.`;
}

describe("envConfigProvider", () => {
  it("reads a record without touching the process environment", () => {
    expect(
      readConfig(NAME, {
        provider: envConfigProvider({ NAME: "value" }),
        failure,
      }),
    ).toBe("value");
  });

  it("treats a key whose value is undefined as absent", () => {
    // `Object.entries` on a ProcessEnv yields undefined values for deleted
    // keys, and a Map would report those as present.
    expect(() =>
      readConfig(NAME, {
        provider: envConfigProvider({ NAME: undefined }),
        failure,
      }),
    ).toThrowError(/NAME: is not set/u);
  });
});

describe("processConfigProvider", () => {
  it("is the same reader production uses, over this process's environment", () => {
    const previous: string | undefined = process.env["NAME"];
    process.env["NAME"] = "from-process";
    try {
      expect(
        readConfig(NAME, { provider: processConfigProvider(), failure }),
      ).toBe("from-process");
    } finally {
      if (previous === undefined) {
        delete process.env["NAME"];
      } else {
        process.env["NAME"] = previous;
      }
    }
  });
});

describe("requestScopedConfigProvider", () => {
  function withProcessName<A>(value: string | undefined, run: () => A): A {
    const previous: string | undefined = process.env["NAME"];
    if (value === undefined) {
      delete process.env["NAME"];
    } else {
      process.env["NAME"] = value;
    }
    try {
      return run();
    } finally {
      if (previous === undefined) {
        delete process.env["NAME"];
      } else {
        process.env["NAME"] = previous;
      }
    }
  }

  it("supplies a value the process environment does not have", () => {
    // The deployed case: the platform hands the value to the request and
    // leaves the environment without it.
    expect(
      withProcessName(undefined, () =>
        readConfig(NAME, {
          provider: requestScopedConfigProvider({ NAME: "from-request" }),
          failure,
        }),
      ),
    ).toBe("from-request");
  });

  it("wins over the same name in the environment", () => {
    expect(
      withProcessName("from-process", () =>
        readConfig(NAME, {
          provider: requestScopedConfigProvider({ NAME: "from-request" }),
          failure,
        }),
      ),
    ).toBe("from-request");
  });

  it("leaves every other variable readable", () => {
    // Layering must add, not replace: a config that names one request-scoped
    // value and several environmental ones has to see all of them.
    expect(
      withProcessName("from-process", () =>
        readConfig(NAME, {
          provider: requestScopedConfigProvider({ OTHER: "unrelated" }),
          failure,
        }),
      ),
    ).toBe("from-process");
  });
});

describe("readConfig", () => {
  it("accepts any provider, not only an environment-shaped one", () => {
    expect(
      readConfig(NAME, {
        provider: ConfigProvider.fromJson({ NAME: "from-json" }),
        failure,
      }),
    ).toBe("from-json");
  });

  it("renders every issue as NAME: reason, joined, in one thrown error", () => {
    const pair = Config.all({
      first: requiredString({ name: "FIRST", requirements: [] }),
      second: requiredString({ name: "SECOND", requirements: [] }),
    });

    expect(() =>
      readConfig(pair, { provider: envConfigProvider({}), failure }),
    ).toThrowError(
      "Invalid test environment — FIRST: is not set; SECOND: is not set.",
    );
  });

  it("lets the caller own the sentence around the issues", () => {
    // Each configuration group says where its own values live, so this module
    // never has to know about Bitwarden, Vercel, or `.env`.
    expect(() =>
      readConfig(NAME, {
        provider: envConfigProvider({}),
        failure: (issues: string) => `nope: ${issues}. See somewhere.`,
      }),
    ).toThrowError("nope: NAME: is not set; must be lowercase. See somewhere.");
  });

  it("reports a defect as a defect rather than as an invalid variable", () => {
    // An effect that dies is a bug in this repository, not a value an operator
    // typed wrong. Calling it a configuration error would send them looking for
    // something to fix that is not wrong.
    const defective = defectiveConfig(new Error("internal detail"));

    let caught: unknown;
    try {
      readConfig(defective, { provider: envConfigProvider({}), failure });
    } catch (error: unknown) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(UnexpectedBoundaryError);
    expect(caught instanceof Error ? caught.message : "").toBe(
      "An unexpected internal failure ended the configuration read.",
    );
  });

  it("keeps the defect out of the error a reporter would serialize", () => {
    // The first thing a deploy does is read configuration, so this error is the
    // one most likely to be printed whole — by a platform log, by Sentry, by a
    // `console.error(error)`. A provider that suspends holds whatever it was
    // given, and for this module's callers that is routinely a credential, so
    // the defect must not travel on `cause` or on any other property something
    // walking the object could reach.
    const sentinel = "postgresql://user:hunter2@db.internal/neondb";
    const defective = defectiveConfig(new Error(`connect failed: ${sentinel}`));

    let caught: unknown;
    try {
      readConfig(defective, { provider: envConfigProvider({}), failure });
    } catch (error: unknown) {
      caught = error;
    }

    // `inspect` on an Error renders its stack, its `cause`, and its own extra
    // properties, which is what a platform log or an error reporter walks.
    expect(caught instanceof Error ? caught.cause : "unset").toBeUndefined();
    expect(inspect(caught, { depth: null })).not.toContain(sentinel);

    const logged: Array<unknown> = [];
    const spy = vi
      .spyOn(console, "error")
      .mockImplementation((...args: Array<unknown>) => {
        logged.push(...args);
      });
    try {
      console.error("[boot] configuration", caught);
    } finally {
      spy.mockRestore();
    }
    expect(logged.map((entry) => inspect(entry)).join(" ")).not.toContain(
      sentinel,
    );
  });

  it("runs synchronously, so a lazy accessor stays a plain function", () => {
    // Every consumer is a module accessor or an adapter constructor. If reading
    // configuration were asynchronous, each of those would become a boundary
    // its callers have to await.
    const provider = envConfigProvider({ NAME: "value" });
    let seen: string | undefined;
    Effect.runSync(
      Effect.sync(() => {
        seen = readConfig(NAME, { provider, failure });
      }),
    );
    expect(seen).toBe("value");
  });
});

/** A config whose own description throws, which is the defect path. */
function defectiveConfig(defect: Error): Config.Config<{ value: string }> {
  return Config.all({
    value: Config.suspend((): Config.Config<string> => {
      throw defect;
    }),
  });
}
