/**
 * Guardrail: no browser-shareable storage module reads the environment.
 *
 * The storage policy accessor used to live in `storage-policy.ts` and read
 * `process.env` directly, because a module the browser bundle can import may
 * not import the server-only configuration reader. It worked, and it worked by
 * luck: `.env` is hydrated by `processConfigProvider()`, so the accessor saw a
 * deployment's values only in a process where something else had already read
 * configuration. Every caller happened to. Two of them happened to for reasons
 * no reader could see, and none of them would have failed loudly on the day
 * that stopped being true — a variable set in `.env` would have read as absent
 * and the documented default would have applied.
 *
 * The accessor now lives in `storage-policy.server.ts` and goes through the one
 * path to `process.env`. This keeps it there. It reads source text rather than
 * behaviour on purpose: proving the hazard is absent means proving no access
 * exists, and a behavioural test could only ever cover the orderings someone
 * already thought of.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const STORAGE_DIRECTORY: string = dirname(fileURLToPath(import.meta.url));

/**
 * The storage directory's browser-shareable modules, read as a whole rather
 * than listed one by one, so a module added beside them inherits the rule.
 */
function sharedModules(): string[] {
  return readdirSync(STORAGE_DIRECTORY, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith(".ts") &&
        !entry.name.includes(".server.") &&
        !entry.name.includes(".test."),
    )
    .map((entry) => join(STORAGE_DIRECTORY, entry.name));
}

const files: string[] = sharedModules();

describe("browser-shareable storage modules", () => {
  it("covers the modules the browser bundle can reach", () => {
    // Fails if the set is ever emptied or renamed, which would otherwise turn
    // this suite into a no-op that keeps passing.
    expect(files.length).toBeGreaterThanOrEqual(3);
    expect(files.some((file) => file.endsWith("storage-policy.ts"))).toBe(true);
  });

  it.each(files)("%s reads no environment", (file: string) => {
    const source: string = readFileSync(file, "utf8");

    expect(
      stripComments(source),
      `${file} reads the environment. A module the browser bundle can import cannot hydrate .env, so the read would silently report every deployment value as absent — put it in a .server module that goes through processConfigProvider().`,
    ).not.toMatch(/process\.env|import\.meta\.env/u);
  });
});

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/(^|[^:])\/\/.*$/gmu, "$1");
}
