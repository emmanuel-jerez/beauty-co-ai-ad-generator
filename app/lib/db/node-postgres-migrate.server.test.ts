import { describe, expect, it, vi } from "vitest";

import {
  PGVECTOR_EXTENSION_SQL,
  PRODUCTION_MIGRATIONS_FOLDER,
  runNodePostgresMigration,
  type NodePostgresMigrationConnection,
} from "./node-postgres-migrate.server";

const DATABASE_URL =
  "postgres://user:password@prod-pooler.example.aws.neon.tech/database";

interface MigrationStub {
  connection: NodePostgresMigrationConnection<object>;
  database: object;
  close: ReturnType<typeof vi.fn<() => Promise<void>>>;
}

function migrationStub(): MigrationStub {
  const database = {};
  const close = vi.fn(async (): Promise<void> => {});
  return { connection: { database, close }, database, close };
}

const noPreparation = async (): Promise<void> => {};

describe("runNodePostgresMigration", () => {
  it("opens the confirmed URL and applies the committed migration folder", async () => {
    const stub = migrationStub();
    const open = vi.fn(() => stub.connection);
    const apply = vi.fn(async (): Promise<void> => {});

    await runNodePostgresMigration(DATABASE_URL, {
      open,
      prepare: noPreparation,
      apply,
    });

    expect(open).toHaveBeenCalledWith(DATABASE_URL);
    expect(apply).toHaveBeenCalledWith(stub.database, {
      migrationsFolder: PRODUCTION_MIGRATIONS_FOLDER,
    });
    expect(stub.close).toHaveBeenCalledTimes(1);
  });

  it("prepares the opened database before any migration applies", async () => {
    const events: string[] = [];
    const stub = migrationStub();

    await runNodePostgresMigration(DATABASE_URL, {
      open: () => stub.connection,
      prepare: async (database): Promise<void> => {
        expect(database).toBe(stub.database);
        events.push("prepare");
      },
      apply: async (): Promise<void> => {
        events.push("apply");
      },
    });

    expect(events).toEqual(["prepare", "apply"]);
  });

  it("does not apply anything when the node-postgres pool cannot open", async () => {
    const apply = vi.fn(async (): Promise<void> => {});

    await expect(
      runNodePostgresMigration(DATABASE_URL, {
        open: () => {
          throw new Error("pg pool refused");
        },
        prepare: noPreparation,
        apply,
      }),
    ).rejects.toThrow(/pg pool refused/);

    expect(apply).not.toHaveBeenCalled();
  });

  it("does not apply anything and still closes the pool when preparation fails", async () => {
    const stub = migrationStub();
    const apply = vi.fn(async (): Promise<void> => {});

    await expect(
      runNodePostgresMigration(DATABASE_URL, {
        open: () => stub.connection,
        prepare: async () => {
          throw new Error("extension refused");
        },
        apply,
      }),
    ).rejects.toThrow(/extension refused/);

    expect(apply).not.toHaveBeenCalled();
    expect(stub.close).toHaveBeenCalledTimes(1);
  });

  it("closes the node-postgres pool after a migration failure", async () => {
    const stub = migrationStub();

    await expect(
      runNodePostgresMigration(DATABASE_URL, {
        open: () => stub.connection,
        prepare: noPreparation,
        apply: async () => {
          throw new Error("migration failed");
        },
      }),
    ).rejects.toThrow(/migration failed/);

    expect(stub.close).toHaveBeenCalledTimes(1);
  });

  it("closes the node-postgres pool only after migration work settles", async () => {
    const events: string[] = [];
    const database = {};

    await runNodePostgresMigration(DATABASE_URL, {
      open: () => ({
        database,
        close: async (): Promise<void> => {
          events.push("close");
        },
      }),
      prepare: noPreparation,
      apply: async (): Promise<void> => {
        events.push("apply");
      },
    });

    expect(events).toEqual(["apply", "close"]);
  });
});

describe("the pgvector preparation statement", () => {
  it("is idempotent by construction, so every entry point can run it first", () => {
    expect(PGVECTOR_EXTENSION_SQL).toBe(
      'CREATE EXTENSION IF NOT EXISTS "vector"',
    );
  });
});
