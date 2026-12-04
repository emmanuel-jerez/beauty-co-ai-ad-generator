import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * Pins the migration entry-point wiring the pgvector requirement depends on.
 *
 * Migration 0008 needs the `vector` extension, drizzle-kit cannot create it,
 * and hand-written migrations are forbidden — so every path that applies
 * migrations must run the shared idempotent statement first. Two code paths
 * carry that duty: the node-postgres transport (preview, rehearsal,
 * production) and `scripts/db-migrate.ts` (local `db:migrate`, the
 * `migration-validation` job, and `test:db`'s first step). This suite fails
 * when a script drifts back to bare drizzle-kit, which would break
 * "migrations apply from nothing" on any database without the extension.
 */

function repoFile(relativePath: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../${relativePath}`, import.meta.url)),
    "utf8",
  );
}

describe("migration entry-point wiring", () => {
  it("routes pnpm db:migrate through the extension-ensuring script", () => {
    const packageJson: unknown = JSON.parse(repoFile("package.json"));
    if (
      typeof packageJson !== "object" ||
      packageJson === null ||
      !("scripts" in packageJson)
    ) {
      throw new Error("package.json has no scripts block");
    }
    const scripts: unknown = packageJson.scripts;
    if (typeof scripts !== "object" || scripts === null) {
      throw new Error("package.json scripts is not an object");
    }

    expect(Object.entries(scripts)).toContainEqual([
      "db:migrate",
      "tsx scripts/db-migrate.ts",
    ]);
  });

  it("keeps db-migrate ensuring the extension before drizzle-kit runs", () => {
    const source = repoFile("scripts/db-migrate.ts");

    expect(source).toContain("PGVECTOR_EXTENSION_SQL");
    expect(source.indexOf("PGVECTOR_EXTENSION_SQL")).toBeLessThan(
      source.indexOf('"drizzle-kit", "migrate"'),
    );
  });

  it("keeps the database-test entry point on the same shared script", () => {
    const source = repoFile("scripts/run-db-tests.ts");

    expect(source).toContain('"db:migrate"');
    expect(source).not.toContain("drizzle-kit");
  });
});
