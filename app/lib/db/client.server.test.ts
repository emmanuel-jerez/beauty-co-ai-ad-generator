import { inspect } from "node:util";

import { Pool } from "@neondatabase/serverless";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "./client.server";

/**
 * Unit tests for the client's lifecycle. No database is involved and none is
 * needed: constructing a pool does not connect, so creation, reuse, and
 * teardown are all observable without a server. The behaviour against a real
 * database lives in `schema.db.test.ts`.
 *
 * Each test imports a fresh copy of the module, because the whole point of the
 * thing under test is a module-level cache.
 */
const DATABASE_URL = "postgresql://user:pw@db.example.test/neondb";

async function freshClient(): Promise<typeof import("./client.server")> {
  vi.resetModules();
  return import("./client.server");
}

/**
 * The pool the client handed to Drizzle. Reached through Drizzle's own handle
 * rather than a new export, so the module keeps its two-function surface.
 */
function poolOf(db: Database): Pool {
  const client: unknown = Reflect.get(db, "$client");
  if (!(client instanceof Pool)) {
    throw new Error("expected the Drizzle client to expose its pool");
  }
  return client;
}

let originalDatabaseUrl: string | undefined;

beforeEach(() => {
  originalDatabaseUrl = process.env["DATABASE_URL"];
  process.env["DATABASE_URL"] = DATABASE_URL;
});

afterEach(() => {
  if (originalDatabaseUrl === undefined) {
    delete process.env["DATABASE_URL"];
  } else {
    process.env["DATABASE_URL"] = originalDatabaseUrl;
  }
});

describe("getDatabase", () => {
  it("hands back one client for the life of the process", async () => {
    const { getDatabase, closeDatabase } = await freshClient();
    try {
      expect(getDatabase()).toBe(getDatabase());
    } finally {
      await closeDatabase();
    }
  });

  it("fails with a message naming the variable when it is missing", async () => {
    delete process.env["DATABASE_URL"];
    const { getDatabase } = await freshClient();

    expect(() => getDatabase()).toThrowError(/DATABASE_URL/);
  });

  it("refuses to open a pool when a preview deployment is on production", async () => {
    // The wiring, not the rule. `deployment-database.server.test.ts` proves the
    // rule; this proves the client actually consults it — which is the half
    // that was missing while every preview deployment used production for
    // days.
    await withDeploymentEnvironment(
      { VERCEL_ENV: "preview", PRODUCTION_DATABASE_HOST: "db.example.test" },
      async () => {
        const { getDatabase } = await freshClient();

        expect(() => getDatabase()).toThrowError(
          /must not read or write production's database/u,
        );
      },
    );
  });

  it("keeps the connection string out of the refusal", async () => {
    // The guard receives a hostname and never the URL, so there is nothing for
    // a message to leak. This is what pins that.
    await withDeploymentEnvironment(
      { VERCEL_ENV: "preview", PRODUCTION_DATABASE_HOST: "db.example.test" },
      async () => {
        const { getDatabase } = await freshClient();

        let thrown: unknown;
        try {
          getDatabase();
        } catch (error: unknown) {
          thrown = error;
        }
        const rendered: string = inspect(thrown, { depth: 5 });
        expect(rendered).not.toContain(DATABASE_URL);
        expect(rendered).not.toContain("pw");
      },
    );
  });

  it("opens on production even when the production host is malformed", async () => {
    // Production never consults PRODUCTION_DATABASE_HOST, so a stray newline
    // pasted into it must not stop production opening connections. The lazy
    // read in the guard is what makes this true; without it the variable's
    // own validation would throw before the environment was even considered.
    await withDeploymentEnvironment(
      {
        VERCEL_ENV: "production",
        PRODUCTION_DATABASE_HOST: "db.example.test\n",
      },
      async () => {
        const { getDatabase, closeDatabase } = await freshClient();
        try {
          expect(getDatabase()).toBeDefined();
        } finally {
          await closeDatabase();
        }
      },
    );
  });

  it("opens normally on a preview deployment with its own database", async () => {
    await withDeploymentEnvironment(
      {
        VERCEL_ENV: "preview",
        PRODUCTION_DATABASE_HOST: "production.example.test",
      },
      async () => {
        const { getDatabase, closeDatabase } = await freshClient();
        try {
          expect(getDatabase()).toBeDefined();
        } finally {
          await closeDatabase();
        }
      },
    );
  });
});

/** Set deployment variables for one test, then put the environment back. */
async function withDeploymentEnvironment(
  entries: Record<string, string>,
  run: () => Promise<void>,
): Promise<void> {
  const previous: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(entries)) {
    previous[name] = process.env[name];
    process.env[name] = value;
  }
  try {
    await run();
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
}

describe("closeDatabase", () => {
  it("does nothing when nothing ever queried", async () => {
    const { closeDatabase } = await freshClient();

    await expect(closeDatabase()).resolves.toBeUndefined();
  });

  it("is safe to call twice", async () => {
    const { getDatabase, closeDatabase } = await freshClient();
    getDatabase();

    await closeDatabase();
    await expect(closeDatabase()).resolves.toBeUndefined();
  });

  it("lets a later caller open a fresh pool", async () => {
    const { getDatabase, closeDatabase } = await freshClient();
    const first = getDatabase();
    await closeDatabase();

    const second = getDatabase();
    expect(second).not.toBe(first);
    await closeDatabase();
  });
});

describe("the pool's error listener", () => {
  it("keeps a dead idle connection off the process and its detail out of the log", async () => {
    const { getDatabase, closeDatabase } = await freshClient();
    const logged: Array<unknown> = [];
    vi.spyOn(console, "error").mockImplementation((...args: Array<unknown>) => {
      logged.push(...args);
    });

    // What the driver emits is the one error on this path that is holding the
    // connection string it dialed, on `cause` and on its own properties. An
    // unhandled 'error' event would also take the process down, so emitting one
    // and returning is half the assertion.
    const leaky = new Error("connection terminated unexpectedly", {
      cause: new Error(`connect ECONNREFUSED ${DATABASE_URL}`),
    });
    Object.assign(leaky, { connectionString: DATABASE_URL });

    try {
      expect(poolOf(getDatabase()).emit("error", leaky)).toBe(true);
    } finally {
      vi.restoreAllMocks();
      await closeDatabase();
    }

    const line = logged
      .map((entry) => inspect(entry, { depth: null }))
      .join(" ");
    expect(line).toContain(
      "[db] idle pool connection error: connection terminated unexpectedly",
    );
    expect(line).not.toContain(DATABASE_URL);
  });
});
