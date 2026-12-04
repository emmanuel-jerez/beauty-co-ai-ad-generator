import { describe, expect, it } from "vitest";

import {
  accessScopesClaimSchema,
  APP_ACCESS_SCOPES,
  appAccessScopeSchema,
} from "./access";

/**
 * The claim schema is the boundary between a Clerk Dashboard text field and
 * this application's authorization. Everything an administrator can type into
 * `public_metadata.accessScopes` arrives here, so the cases below are that
 * field's realistic contents rather than a type's happy path.
 *
 * The rule the whole file exists to enforce: nothing that arrives malformed may
 * throw, and nothing unrecognized may be treated as access.
 */
describe("appAccessScopeSchema", () => {
  it("accepts exactly the three archetypes in brief §5", () => {
    expect([...APP_ACCESS_SCOPES]).toEqual(["admin", "reviewer", "creator"]);
  });

  it.each(["administrator", "org:admin", "Admin", "", "marketer"])(
    "rejects %s",
    (value: string) => {
      expect(appAccessScopeSchema.safeParse(value).success).toBe(false);
    },
  );
});

describe("accessScopesClaimSchema", () => {
  it("reads the ordinary array an administrator writes", () => {
    expect(accessScopesClaimSchema.parse(["admin", "creator"])).toEqual([
      "admin",
      "creator",
    ]);
  });

  it("reads a single scope written without brackets", () => {
    expect(accessScopesClaimSchema.parse("reviewer")).toEqual(["reviewer"]);
  });

  it("drops a repeated scope rather than granting it twice", () => {
    expect(accessScopesClaimSchema.parse(["admin", "admin"])).toEqual([
      "admin",
    ]);
  });

  it("keeps the recognized scopes beside an unrecognized one", () => {
    // A scope a newer version knows must not cost someone their existing
    // access, so the unknown entry is dropped rather than the whole grant.
    expect(accessScopesClaimSchema.parse(["admin", "superuser"])).toEqual([
      "admin",
    ]);
  });

  it.each([
    ["nothing at all", undefined],
    ["null", null],
    ["an empty array", []],
    ["a number", 7],
    ["an object", { admin: true }],
    ["an array of objects", [{ scope: "admin" }]],
    ["only unrecognized scopes", ["superuser", "billing"]],
  ])("yields no scopes for %s, without throwing", (_label, value) => {
    // Every one of these is a typo in a Dashboard field. Failing closed makes
    // it one person locked out and asking; throwing would make it a 500 on
    // every page load for that person, with the cause nowhere near the effect.
    expect(accessScopesClaimSchema.parse(value)).toEqual([]);
  });
});
