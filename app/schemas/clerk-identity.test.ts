import { describe, expect, it } from "vitest";

import {
  clerkContinuationIdentitySchema,
  clerkIdentityProfileSchema,
  clerkSessionIdentitySchema,
  normalizedEmailSchema,
  optionalDisplayNameSchema,
} from "./clerk-identity";

// These schemas exist to keep a write from reaching Postgres in a shape a CHECK
// constraint would reject, so the cases below are the constraints restated:
// `users_email_check` (lowercase, trimmed, email-shaped),
// `users_display_name_check` (NULL or non-blank), and the non-empty check on
// the Clerk identifier. `app/lib/auth/identity-sync.db.test.ts` proves the other
// half — that Postgres really does reject what these reject.
describe("normalizedEmailSchema", () => {
  it("lowercases and trims, because uniqueness depends on it", () => {
    expect(normalizedEmailSchema.parse("  Ada@Example.COM  ")).toBe(
      "ada@example.com",
    );
  });

  it("accepts an address that is already normalized", () => {
    expect(normalizedEmailSchema.parse("ada@example.com")).toBe(
      "ada@example.com",
    );
  });

  it.each([
    ["an empty string", ""],
    ["whitespace only", "   "],
    ["no domain", "ada@"],
    ["no local part", "@example.com"],
    ["no dot in the domain", "ada@example"],
    // Accepted by many email validators, rejected by users_email_check, which
    // wants at least two characters after the final dot. The two must agree, or
    // this schema becomes a false reassurance.
    ["a single-character final label", "ada@example.c"],
  ])("rejects %s", (_label: string, value: string) => {
    expect(normalizedEmailSchema.safeParse(value).success).toBe(false);
  });
});

describe("optionalDisplayNameSchema", () => {
  it.each([
    ["undefined", undefined],
    ["null", null],
    ["an empty string", ""],
    ["whitespace", "  \t "],
  ])("turns %s into NULL rather than a blank name", (_label, value) => {
    expect(optionalDisplayNameSchema.parse(value)).toBeNull();
  });

  it("trims a real name", () => {
    expect(optionalDisplayNameSchema.parse("  Ada Lovelace ")).toBe(
      "Ada Lovelace",
    );
  });
});

describe("clerkSessionIdentitySchema", () => {
  it("accepts a session identity", () => {
    expect(
      clerkSessionIdentitySchema.parse({ clerkUserId: "user_123" }),
    ).toEqual({ clerkUserId: "user_123" });
  });

  it("ignores anything else the session carries", () => {
    // Scopes travel separately, parsed by app/schemas/access.ts. Identity is
    // deliberately the narrower thing, so a malformed grant cannot make a
    // request anonymous.
    expect(
      clerkSessionIdentitySchema.parse({
        clerkUserId: "user_123",
        accessScopes: ["admin"],
      }),
    ).toEqual({ clerkUserId: "user_123" });
  });

  it.each([
    ["no user", {}],
    ["a null user, as a signed-out session reports it", { clerkUserId: null }],
    ["a blank identifier", { clerkUserId: "  " }],
  ])("rejects a session with %s", (_label: string, value: unknown) => {
    expect(clerkSessionIdentitySchema.safeParse(value).success).toBe(false);
  });
});

describe("clerkContinuationIdentitySchema", () => {
  it("accepts only the non-secret identifiers a continuation needs", () => {
    expect(
      clerkContinuationIdentitySchema.parse({
        clerkUserId: "user_123",
        clerkSessionId: "sess_123",
        sessionToken: "must-not-be-persisted",
        accessScopes: ["admin"],
      }),
    ).toEqual({
      clerkUserId: "user_123",
      clerkSessionId: "sess_123",
    });
  });

  it.each([
    ["a missing user", { clerkSessionId: "sess_123" }],
    ["a missing session", { clerkUserId: "user_123" }],
    ["a blank identifier", { clerkUserId: "user_123", clerkSessionId: "  " }],
  ])("rejects %s", (_label: string, value: unknown) => {
    expect(clerkContinuationIdentitySchema.safeParse(value).success).toBe(
      false,
    );
  });
});

describe("clerkIdentityProfileSchema", () => {
  it("normalizes everything a synchronization write needs", () => {
    const parsed = clerkIdentityProfileSchema.parse({
      email: " ADA@Example.com ",
      displayName: "   ",
    });

    expect(parsed).toEqual({ email: "ada@example.com", displayName: null });
  });

  it("rejects a profile with no email address at all", () => {
    // Reachable in principle: an invited Clerk user whose addresses have not
    // been returned. A user row without an email is not something this
    // workspace can hold, so this has to fail before the write is attempted.
    const result = clerkIdentityProfileSchema.safeParse({
      email: undefined,
      displayName: "Ada Lovelace",
    });

    expect(result.success).toBe(false);
  });
});
