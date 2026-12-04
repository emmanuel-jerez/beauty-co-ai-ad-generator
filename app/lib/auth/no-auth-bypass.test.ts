/**
 * Guardrail: no authentication decision may depend on the environment.
 *
 * The reference repository's protected layout begins with
 * `if (process.env["NODE_ENV"] === "development") return;` — one line that makes
 * every protected route public on a developer's machine. This repository
 * deliberately does not port it (invariant 13 in docs/AGENTS.md): development
 * signs in against a real Clerk account with real scopes, so the authorization
 * path that runs in production is the one that gets exercised all day.
 *
 * That decision is worth exactly as much as it is enforced. A reviewer will
 * catch the line in a diff that adds it on purpose; this catches the one added
 * while debugging and forgotten, which is the way bypasses actually ship.
 *
 * It reads source text rather than behavior on purpose. A behavioral test would
 * have to set NODE_ENV and prove nothing changed, which can only ever cover the
 * branches someone already thought of.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const HERE: string = dirname(fileURLToPath(import.meta.url));
const APP_ROOT: string = resolve(HERE, "../..");

/**
 * Every module that participates in deciding whether a request may proceed.
 * The auth directory is read as a whole rather than listed file by file, so a
 * module added to it inherits the rule.
 */
const AUTH_DIRECTORY: string = HERE;
const ADDITIONAL_GUARDED_FILES: readonly string[] = [
  join(APP_ROOT, "routes/protected.tsx"),
];

/**
 * Environment reads that could gate an authorization decision.
 * `import.meta.env.DEV` is Vite's build-time equivalent of the same mistake,
 * and is just as capable of removing the wall from a production bundle if the
 * mode is ever set wrong.
 */
const ENVIRONMENT_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> =
  [
    { label: "process.env.NODE_ENV", pattern: /NODE_ENV/u },
    { label: "import.meta.env.DEV", pattern: /import\.meta\.env/u },
    { label: "VERCEL_ENV", pattern: /VERCEL_ENV/u },
  ];

function guardedFiles(): string[] {
  const authFiles: string[] = readdirSync(AUTH_DIRECTORY, {
    withFileTypes: true,
  })
    .filter(
      (entry) =>
        entry.isFile() &&
        (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) &&
        !entry.name.endsWith(".test.ts") &&
        !entry.name.endsWith(".test.tsx"),
    )
    .map((entry) => join(AUTH_DIRECTORY, entry.name));

  return [...authFiles, ...ADDITIONAL_GUARDED_FILES];
}

const files: string[] = guardedFiles();

describe("authentication has no environment-dependent bypass", () => {
  it("guards every module in the auth directory and the protected layout", () => {
    // Fails if the directory is ever emptied or renamed, which would otherwise
    // turn this suite into a no-op that keeps passing.
    expect(files.length).toBeGreaterThanOrEqual(6);
    expect(files.some((file) => file.endsWith("protected.tsx"))).toBe(true);
    expect(files.some((file) => file.endsWith("access-scopes.server.ts"))).toBe(
      true,
    );
  });

  it.each(files)("%s reads no environment mode", (file: string) => {
    const source: string = readFileSync(file, "utf8");

    for (const { label, pattern } of ENVIRONMENT_PATTERNS) {
      // The comments in these files discuss the bypass they refuse to have, so
      // only code is checked — a rule that cannot be explained in a comment is
      // a rule nobody will understand in six months.
      expect(
        stripComments(source),
        `${file} reads ${label}. Authorization must not depend on the environment (invariant 13).`,
      ).not.toMatch(pattern);
    }
  });
});

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/(^|[^:])\/\/.*$/gmu, "$1");
}
