import { describe, expect, it } from "vitest";

import { parseNeonBranch, redactSecrets } from "./neon-api";

const API_KEY = "fake-neon-api-key";
const CONNECTION_URI =
  "postgres://neondb_owner:fake-branch-password@ep-child.example.neon.tech/neondb";

describe("redactSecrets", () => {
  it("replaces every occurrence of every provided secret", () => {
    expect(
      redactSecrets(`${API_KEY} then ${CONNECTION_URI} then ${API_KEY}`, [
        API_KEY,
        CONNECTION_URI,
      ]),
    ).toBe("[redacted] then [redacted] then [redacted]");
  });

  it("ignores absent and empty secrets", () => {
    expect(redactSecrets("message", [undefined, ""])).toBe("message");
  });
});

describe("parseNeonBranch", () => {
  it("reads the fields this repository makes branch decisions on", () => {
    expect(
      parseNeonBranch({
        id: "br-preview",
        parent_id: "br-production",
        default: false,
        protected: true,
        current_state: "ready",
      }),
    ).toEqual({
      id: "br-preview",
      parentId: "br-production",
      isDefault: false,
      isProtected: true,
      currentState: "ready",
    });
  });

  it("treats a missing flag as false rather than unknown", () => {
    // Load-bearing in the fail-open direction, which is why it is pinned here:
    // a `default` or `protected` flag Neon stops sending reads as `false` and
    // stops refusing anything. The pinned ids and the runtime host guard are
    // what make that survivable — see the note on parseNeonBranch.
    expect(parseNeonBranch({ id: "br-preview" })).toEqual({
      id: "br-preview",
      parentId: undefined,
      isDefault: false,
      isProtected: false,
      currentState: undefined,
    });
  });

  it("rejects anything that does not carry a branch id", () => {
    for (const value of [undefined, null, "br-preview", {}, { id: "" }, []]) {
      expect(parseNeonBranch(value)).toBeUndefined();
    }
  });

  it("ignores non-string values in string fields", () => {
    expect(
      parseNeonBranch({ id: "br-preview", parent_id: 7, current_state: false }),
    ).toEqual({
      id: "br-preview",
      parentId: undefined,
      isDefault: false,
      isProtected: false,
      currentState: undefined,
    });
  });
});
