import { describe, expect, it } from "vitest";

import {
  GENERATION_RULE_AUTHORITY_MAX_UTF8_BYTES,
  generationRuleAuthorityBudgetViolation,
  generationRuleAuthorityFitsBudget,
  generationRuleAuthorityUtf8Bytes,
} from "./authority-budget";

describe("generation rule authority budget", () => {
  it("accepts the last complete payload below the production boundary and rejects the next character", () => {
    let rule = "x".repeat(GENERATION_RULE_AUTHORITY_MAX_UTF8_BYTES / 2);
    while (
      !generationRuleAuthorityFitsBudget({
        brandRules: [rule],
        claimRules: [],
      })
    ) {
      rule = rule.slice(0, -1);
    }

    const acceptedBytes = generationRuleAuthorityUtf8Bytes({
      brandRules: [rule],
      claimRules: [],
    });
    expect(acceptedBytes).toBeLessThanOrEqual(
      GENERATION_RULE_AUTHORITY_MAX_UTF8_BYTES,
    );
    expect(
      generationRuleAuthorityUtf8Bytes({
        brandRules: [`${rule}x`],
        claimRules: [],
      }),
    ).toBeGreaterThan(GENERATION_RULE_AUTHORITY_MAX_UTF8_BYTES);
  });

  it("measures UTF-8 bytes and rejects the largest product-specific superset without truncation", () => {
    const brandRules = ["é"];
    const global = {
      productId: null,
      kind: "required" as const,
      text: "global",
    };
    const scoped = {
      productId: "product-a",
      kind: "prohibited" as const,
      text: "scoped",
    };
    const globalBytes = generationRuleAuthorityUtf8Bytes({
      brandRules,
      claimRules: [{ kind: global.kind, text: global.text }],
    });
    const scopedBytes = generationRuleAuthorityUtf8Bytes({
      brandRules,
      claimRules: [
        { kind: global.kind, text: global.text },
        { kind: scoped.kind, text: scoped.text },
      ],
    });

    expect(
      generationRuleAuthorityBudgetViolation({
        brandRules,
        claimRules: [global, scoped],
        maximumUtf8Bytes: globalBytes,
      }),
    ).toEqual({ productId: "product-a", utf8Bytes: scopedBytes });
    expect(
      generationRuleAuthorityUtf8Bytes({ brandRules, claimRules: [] }),
    ).toBe(
      generationRuleAuthorityUtf8Bytes({ brandRules: ["e"], claimRules: [] }) +
        2,
    );
  });
});
