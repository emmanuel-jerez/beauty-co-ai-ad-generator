import { describe, expect, it } from "vitest";

import {
  AUDIT_ACTOR_KINDS,
  AUDIT_METADATA_MAX_BYTES,
  auditActionSchema,
  auditEventInputSchema,
  auditMetadataSchema,
  auditTargetTypeSchema,
} from "./audit";

describe("audit action format", () => {
  it("accepts a dotted lowercase namespace", () => {
    expect(auditActionSchema.parse("library.asset.promoted")).toBe(
      "library.asset.promoted",
    );
  });

  it("accepts the reserved database-test namespace", () => {
    // `scripts/db-test-sweep.ts` clears audit rows by this prefix, so the
    // format has to permit it or the suite cannot fence itself.
    expect(auditActionSchema.safeParse("db_test.recorded").success).toBe(true);
  });

  it("rejects a single segment, so every action is namespaced", () => {
    expect(auditActionSchema.safeParse("promoted").success).toBe(false);
  });

  it("rejects mixed case, which is what makes a history unsearchable", () => {
    expect(auditActionSchema.safeParse("Library.Asset.Promoted").success).toBe(
      false,
    );
  });

  it("treats the separator as a literal dot", () => {
    // The regex reaches Postgres as a CHECK constraint, and the escape is easy
    // to lose in transit — a bare `.` there would accept any character between
    // the segments and quietly stop being a format at all.
    expect(auditActionSchema.safeParse("library@asset").success).toBe(false);
  });

  it("rejects a blank action", () => {
    expect(auditActionSchema.safeParse("   ").success).toBe(false);
  });
});

describe("audit target type", () => {
  it("accepts a lowercase token with underscores", () => {
    expect(auditTargetTypeSchema.parse("generation_run")).toBe(
      "generation_run",
    );
  });

  it("rejects a dotted value, which is an action rather than a target", () => {
    expect(auditTargetTypeSchema.safeParse("generation.run").success).toBe(
      false,
    );
  });
});

describe("audit metadata safety", () => {
  it("accepts an ordinary state-change record", () => {
    expect(
      auditMetadataSchema.parse({ from: "draft", to: "approved" }),
    ).toEqual({ from: "draft", to: "approved" });
  });

  it.each([
    "password",
    "sessionToken",
    "CLERK_SECRET_KEY",
    "authorization",
    "DATABASE_URL",
    "apiKey",
  ])("rejects %s as a key", (key: string) => {
    const result = auditMetadataSchema.safeParse({ [key]: "value" });

    expect(result.success).toBe(false);
  });

  it("rejects a credential nested inside a value", () => {
    // The realistic accident is spreading a context object in, not naming a
    // top-level key `password`.
    const result = auditMetadataSchema.safeParse({
      request: { headers: { cookie: "session=…" } },
    });

    expect(result.success).toBe(false);
  });

  it("names the offending path so the fix is obvious", () => {
    const result = auditMetadataSchema.safeParse({
      actor: { apiKey: "value" },
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues[0]?.path).toEqual(["actor", "apiKey"]);
  });

  it("rejects metadata that copies the thing instead of describing it", () => {
    const result = auditMetadataSchema.safeParse({
      body: "x".repeat(AUDIT_METADATA_MAX_BYTES + 1),
    });

    expect(result.success).toBe(false);
  });

  it("survives a circular structure rather than throwing", () => {
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;

    // A thrown TypeError from JSON.stringify would surface as an unrelated
    // failure from whatever was recording the event.
    expect(auditMetadataSchema.safeParse(circular).success).toBe(false);
  });
});

describe("audit event input", () => {
  it("pairs a user actor with a user id", () => {
    const parsed = auditEventInputSchema.parse({
      actor: {
        kind: "user",
        userId: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
      },
      action: "library.asset.promoted",
      targetType: "asset",
      targetId: "asset-1",
    });

    expect(parsed.actor.kind).toBe("user");
    expect(parsed.metadata).toEqual({});
  });

  it("rejects a user actor with no user id", () => {
    const result = auditEventInputSchema.safeParse({
      actor: { kind: "user" },
      action: "library.asset.promoted",
      targetType: "asset",
    });

    expect(result.success).toBe(false);
  });

  it("normalizes a missing target id to null", () => {
    const parsed = auditEventInputSchema.parse({
      actor: { kind: "system" },
      action: "outbox.sweep.completed",
      targetType: "outbox_event",
    });

    expect(parsed.targetId).toBeNull();
  });

  it("knows both actor kinds", () => {
    expect([...AUDIT_ACTOR_KINDS].sort()).toEqual(["system", "user"]);
  });
});
