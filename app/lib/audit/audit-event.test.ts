import { describe, expect, it } from "vitest";

import { auditEventValues } from "./audit-event";

const ACTOR_ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

describe("auditEventValues", () => {
  it("flattens a user actor into the two columns Postgres stores", () => {
    const values = auditEventValues({
      actor: { kind: "user", userId: ACTOR_ID },
      action: "library.asset.promoted",
      targetType: "asset",
      targetId: "asset-1",
      metadata: { from: "draft", to: "approved" },
    });

    expect(values.actorKind).toBe("user");
    expect(values.actorUserId).toBe(ACTOR_ID);
  });

  it("leaves a system actor pointing at nobody", () => {
    // The alternative — a fabricated service-account row — would put a person
    // in the history who does not exist.
    const values = auditEventValues({
      actor: { kind: "system" },
      action: "outbox.sweep.completed",
      targetType: "outbox_event",
    });

    expect(values.actorKind).toBe("system");
    expect(values.actorUserId).toBeNull();
  });

  it("defaults metadata to an empty object rather than null", () => {
    const values = auditEventValues({
      actor: { kind: "system" },
      action: "outbox.sweep.completed",
      targetType: "outbox_event",
    });

    expect(values.metadata).toEqual({});
  });

  it("names the field when the record is malformed", () => {
    expect(() =>
      auditEventValues({
        actor: { kind: "system" },
        action: "Not An Action",
        targetType: "asset",
      }),
    ).toThrow(/action/u);
  });

  it("refuses metadata carrying a credential", () => {
    // Throwing here is what takes the unaudited business write down with it:
    // an action that cannot be recorded safely must not commit.
    expect(() =>
      auditEventValues({
        actor: { kind: "system" },
        action: "outbox.sweep.completed",
        targetType: "outbox_event",
        metadata: { sessionToken: "…" },
      }),
    ).toThrow(/metadata/u);
  });
});
