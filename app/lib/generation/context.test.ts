import { describe, expect, it } from "vitest";

import { generationExecutionAuthorityHash } from "./context.server";

const authority = {
  promptVersionId: "prompt-v1",
  prompt: "Governed prompt",
  policyId: "policy-v1",
  policy: { attemptBudget: 3 },
  routes: { text: "route-v1", embedding: "embedding-v1" },
  rules: ["Evidence first"],
  sourceFacts: [{ checksumSha256: "ab".repeat(32) }],
  sourceImageAuthorities: [
    {
      sourceIndex: 0,
      pathname: "previews/asset/preview.webp",
      contentType: "image/webp",
      checksumSha256: "cd".repeat(32),
      pixelWidth: 800,
      pixelHeight: 800,
      sizeInBytes: 4,
    },
  ],
};

describe("generation execution authority identity", () => {
  it("is stable across object key order", () => {
    expect(generationExecutionAuthorityHash(authority)).toBe(
      generationExecutionAuthorityHash({
        sourceFacts: authority.sourceFacts,
        sourceImageAuthorities: authority.sourceImageAuthorities,
        rules: authority.rules,
        routes: authority.routes,
        policy: authority.policy,
        policyId: authority.policyId,
        prompt: authority.prompt,
        promptVersionId: authority.promptVersionId,
      }),
    );
  });

  it.each([
    ["prompt activation", { ...authority, promptVersionId: "prompt-v2" }],
    ["policy activation", { ...authority, policyId: "policy-v2" }],
    [
      "route activation",
      { ...authority, routes: { ...authority.routes, text: "route-v2" } },
    ],
    [
      "judge route activation",
      { ...authority, routes: { ...authority.routes, judge: "judge-v2" } },
    ],
    ["rule activation", { ...authority, rules: ["New governed rule"] }],
    [
      "source reauthorization",
      { ...authority, sourceFacts: [{ checksumSha256: "cd".repeat(32) }] },
    ],
    [
      "preview derivative replacement",
      {
        ...authority,
        sourceImageAuthorities: [
          {
            ...authority.sourceImageAuthorities[0],
            checksumSha256: "ef".repeat(32),
          },
        ],
      },
    ],
  ])("changes after %s", (_label, changed) => {
    expect(generationExecutionAuthorityHash(changed)).not.toBe(
      generationExecutionAuthorityHash(authority),
    );
  });
});
