import { describe, expect, it } from "vitest";

import {
  canTransitionGenerationAttemptStatus,
  GENERATION_ATTEMPT_STATUSES,
  GENERATION_ATTEMPT_TRANSITIONS,
  GENERATION_DELIVERABLE_KINDS,
  GENERATION_MAX_ITEMS_PER_REQUEST,
  GENERATION_MAX_SOURCES,
  GENERATION_OUTPUT_MODES,
  GENERATION_PASTED_TEXT_MAX_LENGTH,
  GENERATION_RUN_REQUESTED_EVENT_TYPE,
  GENERATION_SOURCE_KINDS,
  GENERATION_SOURCE_PURPOSES,
  generatedOutputPathnameSchema,
  generationBriefContextSchema,
  generationOutputContentSchema,
  generationOutputContentSchemaForBrief,
  generationPlacementSchema,
  generationRequestSubmissionSchema,
  generationRunRequestedPayloadSchema,
  generationVisualNoveltyRepresentationSchema,
  TERMINAL_GENERATION_ATTEMPT_STATUSES,
} from "./generation";

const advertorialBrief = {
  deliverableKind: "advertorial",
  angle: "The 40+ skin barrier story",
  supportingClaims: ["dermatologist reviewed"],
  restrictions: ["no medical cure language"],
};

const creatorBrief = {
  deliverableKind: "creator_brief",
  angle: "Morning routine before school run",
  platform: "TikTok",
  targetDurationSeconds: 45,
  deliverableFormat: "vertical video",
  deadlineAt: "2026-09-15T17:00:00.000Z",
  talkingPoints: ["show the texture up close"],
  requiredShots: ["apply on the back of the hand"],
  requiredClaims: [],
  prohibitedClaims: ["cures"],
  callToAction: "Tap the link to try it",
};

const tofBrief = {
  deliverableKind: "tof_ad",
  outputMode: "image_and_copy",
  quantity: 4,
  placements: [{ name: "Instagram Story", aspectRatio: "9:16" }],
  callToAction: "Shop now",
  requiredBadges: [],
  requiredClaims: [],
  prohibitedClaims: [],
};

describe("deliverable kinds and output modes", () => {
  it("is the four standalone Phase 3 deliverables", () => {
    expect([...GENERATION_DELIVERABLE_KINDS]).toEqual([
      "advertorial",
      "creator_brief",
      "tof_ad",
      "bof_ad",
    ]);
  });

  it("is the three TOF/BOF output modes §7.2 names", () => {
    expect([...GENERATION_OUTPUT_MODES]).toEqual([
      "copy_only",
      "image_only",
      "image_and_copy",
    ]);
  });
});

describe("request-bound ad output contracts", () => {
  const copy = {
    headline: "Barrier support",
    primaryText: "A calmer-looking routine.",
    callToAction: "Shop now",
  };

  it.each([
    ["copy_only", { copy }],
    ["image_only", { imageDirection: "Serum beside soft daylight" }],
    ["image_and_copy", { copy, imageDirection: "Serum beside soft daylight" }],
  ] as const)("requires exactly the %s fields", (outputMode, item) => {
    const brief = generationBriefContextSchema.parse({
      ...tofBrief,
      outputMode,
      quantity: 1,
    });
    const schema = generationOutputContentSchemaForBrief(brief);

    expect(
      schema.safeParse({
        deliverableKind: "tof_ad",
        items: [{ placementName: "Instagram Story", ...item }],
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        deliverableKind: "tof_ad",
        items: [
          { placementName: "Instagram Story", ...item },
          { placementName: "Instagram Story", ...item },
        ],
      }).success,
    ).toBe(false);
  });

  it("rejects fields outside the committed output mode", () => {
    const copyOnly = generationOutputContentSchemaForBrief(
      generationBriefContextSchema.parse({
        ...tofBrief,
        outputMode: "copy_only",
        quantity: 1,
      }),
    );
    expect(
      copyOnly.safeParse({
        deliverableKind: "tof_ad",
        items: [
          {
            placementName: "Instagram Story",
            copy,
            imageDirection: "must not trigger an image",
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("binds every item to one uniquely named committed placement", () => {
    const schema = generationOutputContentSchemaForBrief(
      generationBriefContextSchema.parse({
        ...tofBrief,
        outputMode: "copy_only",
        quantity: 1,
        placements: [
          { name: "Instagram Story", aspectRatio: "9:16" },
          { name: "Feed", pixelWidth: 1080, pixelHeight: 1350 },
        ],
      }),
    );

    expect(
      schema.safeParse({
        deliverableKind: "tof_ad",
        items: [{ placementName: "Feed", copy }],
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ deliverableKind: "tof_ad", items: [{ copy }] })
        .success,
    ).toBe(false);
    expect(
      schema.safeParse({
        deliverableKind: "tof_ad",
        items: [{ placementName: "Uncommitted", copy }],
      }).success,
    ).toBe(false);
  });
});

describe("attempt lifecycle", () => {
  it("is the seven states one bounded candidate moves through", () => {
    expect([...GENERATION_ATTEMPT_STATUSES]).toEqual([
      "proposed",
      "reserved",
      "generating",
      "evaluating",
      "accepted",
      "rejected",
      "failed",
    ]);
  });

  it("marks exactly the three states no attempt leaves", () => {
    expect([...TERMINAL_GENERATION_ATTEMPT_STATUSES]).toEqual([
      "accepted",
      "rejected",
      "failed",
    ]);
  });

  it("reaches accepted only through evaluating", () => {
    const acceptingStates = GENERATION_ATTEMPT_STATUSES.filter((from) =>
      GENERATION_ATTEMPT_TRANSITIONS[from].includes("accepted"),
    );

    expect(acceptingStates).toEqual(["evaluating"]);
  });

  it("reaches failed from every non-terminal state", () => {
    for (const from of GENERATION_ATTEMPT_STATUSES) {
      if (TERMINAL_GENERATION_ATTEMPT_STATUSES.includes(from)) continue;
      expect(
        canTransitionGenerationAttemptStatus(from, "failed"),
        `${from} → failed`,
      ).toBe(true);
    }
  });

  it("rejects only where a judgment is made, never mid-provider-call", () => {
    expect(canTransitionGenerationAttemptStatus("generating", "rejected")).toBe(
      false,
    );
  });

  it("never leaves a terminal state", () => {
    for (const from of TERMINAL_GENERATION_ATTEMPT_STATUSES) {
      expect(GENERATION_ATTEMPT_TRANSITIONS[from]).toEqual([]);
    }
  });

  it("never moves backward", () => {
    for (const from of GENERATION_ATTEMPT_STATUSES) {
      for (const to of GENERATION_ATTEMPT_TRANSITIONS[from]) {
        expect(
          GENERATION_ATTEMPT_STATUSES.indexOf(to),
          `${from} → ${to}`,
        ).toBeGreaterThan(GENERATION_ATTEMPT_STATUSES.indexOf(from));
      }
    }
  });
});

describe("source vocabulary", () => {
  it("is Library, temporary upload, or pasted text — never a URL", () => {
    expect([...GENERATION_SOURCE_KINDS]).toEqual([
      "library_reference",
      "workflow_input",
      "pasted_text",
    ]);
  });

  it("names the four things a request attaches a source for", () => {
    expect([...GENERATION_SOURCE_PURPOSES]).toEqual([
      "benchmark_reference",
      "product_visual",
      "brand_asset",
      "supporting_material",
    ]);
  });
});

describe("placements", () => {
  it("accepts a named placement with a ratio, dimensions, or neither", () => {
    expect(
      generationPlacementSchema.parse({
        name: "Feed",
        pixelWidth: 1080,
        pixelHeight: 1350,
      }),
    ).toEqual({ name: "Feed", pixelWidth: 1080, pixelHeight: 1350 });
    expect(
      generationPlacementSchema.parse({ name: "Story", aspectRatio: "9:16" }),
    ).toEqual({ name: "Story", aspectRatio: "9:16" });
  });

  it("rejects half a dimension pair — a width with no height is not a size", () => {
    expect(
      generationPlacementSchema.safeParse({ name: "Feed", pixelWidth: 1080 })
        .success,
    ).toBe(false);
  });

  it("rejects duplicate names and ratios inconsistent with exact dimensions", () => {
    expect(
      generationBriefContextSchema.safeParse({
        ...tofBrief,
        placements: [
          { name: "Feed", aspectRatio: "4:5" },
          { name: "Feed", pixelWidth: 1080, pixelHeight: 1350 },
        ],
      }).success,
    ).toBe(false);
    expect(
      generationPlacementSchema.safeParse({
        name: "Feed",
        pixelWidth: 1080,
        pixelHeight: 1080,
        aspectRatio: "4:5",
      }).success,
    ).toBe(false);
  });
});

describe("brief contexts", () => {
  it("accepts each deliverable's structured context", () => {
    expect(
      generationBriefContextSchema.parse(advertorialBrief).deliverableKind,
    ).toBe("advertorial");
    expect(
      generationBriefContextSchema.parse(creatorBrief).deliverableKind,
    ).toBe("creator_brief");
    expect(generationBriefContextSchema.parse(tofBrief).deliverableKind).toBe(
      "tof_ad",
    );
  });

  it("requires the creator-brief deadline as structured metadata", () => {
    const { deadlineAt, ...withoutDeadline } = creatorBrief;
    void deadlineAt;
    expect(
      generationBriefContextSchema.safeParse(withoutDeadline).success,
    ).toBe(false);
  });

  it("bounds the TOF/BOF quantity at the capability ceiling", () => {
    expect(
      generationBriefContextSchema.safeParse({
        ...tofBrief,
        quantity: GENERATION_MAX_ITEMS_PER_REQUEST + 1,
      }).success,
    ).toBe(false);
  });

  it("rejects one deliverable's fields under another's kind", () => {
    expect(
      generationBriefContextSchema.safeParse({
        ...advertorialBrief,
        deliverableKind: "tof_ad",
      }).success,
    ).toBe(false);
  });
});

describe("generation request submissions", () => {
  const productId = "0d6f9c1a-8b2e-4f3a-9c5d-1e2f3a4b5c6d";
  const audienceId = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
  const funnelId = "2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e";
  const assetId = "3c4d5e6f-7a8b-4c3d-8e4f-5a6b7c8d9e0f";

  const submission = {
    productId,
    audienceId,
    funnelId,
    briefContext: advertorialBrief,
    sources: [
      {
        kind: "library_reference",
        assetId,
        purpose: "benchmark_reference",
        selectionMethod: "semantic_search",
      },
      {
        kind: "pasted_text",
        text: "A competitor advertorial pasted for reference.",
        purpose: "benchmark_reference",
      },
    ],
  };

  it("accepts governed references, context, and source selections", () => {
    expect(
      generationRequestSubmissionSchema.parse(submission).sources,
    ).toHaveLength(2);
  });

  it("bounds pasted reference text explicitly", () => {
    expect(
      generationRequestSubmissionSchema.safeParse({
        ...submission,
        sources: [
          {
            kind: "pasted_text",
            text: "x".repeat(GENERATION_PASTED_TEXT_MAX_LENGTH + 1),
            purpose: "benchmark_reference",
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("bounds how many sources one request may carry", () => {
    expect(
      generationRequestSubmissionSchema.safeParse({
        ...submission,
        sources: Array.from({ length: GENERATION_MAX_SOURCES + 1 }, () => ({
          kind: "pasted_text",
          text: "reference",
          purpose: "supporting_material",
        })),
      }).success,
    ).toBe(false);
  });

  it("rejects a browser claiming a selection method for its own upload", () => {
    expect(
      generationRequestSubmissionSchema.safeParse({
        ...submission,
        sources: [
          {
            kind: "workflow_input",
            assetId,
            purpose: "product_visual",
            selectionMethod: "semantic_search",
          },
        ],
      }).success,
    ).toBe(false);
  });
});

describe("output contents", () => {
  it("accepts real narrative content for an advertorial", () => {
    const content = {
      deliverableKind: "advertorial",
      headline: "Why 40+ skin needs a different routine",
      sections: [{ heading: "The barrier story", body: "Actual copy." }],
    };

    expect(generationOutputContentSchema.parse(content)).toEqual(content);
  });

  it("accepts ad items carrying copy, an image direction, or both", () => {
    const content = {
      deliverableKind: "tof_ad",
      items: [
        {
          placementName: "Story",
          copy: {
            headline: "Glow back",
            primaryText: "Actual primary text.",
            callToAction: "Shop now",
          },
        },
        { imageDirection: "Product on marble, morning light." },
      ],
    };

    expect(generationOutputContentSchema.parse(content)).toEqual(content);
  });

  it("rejects an ad item that is neither copy nor image", () => {
    expect(
      generationOutputContentSchema.safeParse({
        deliverableKind: "bof_ad",
        items: [{ placementName: "Feed" }],
      }).success,
    ).toBe(false);
  });

  it("ties the content document to its deliverable kind", () => {
    expect(
      generationOutputContentSchema.safeParse({
        deliverableKind: "creator_brief",
        headline: "An advertorial shape under a brief's kind",
        sections: [{ body: "copy" }],
      }).success,
    ).toBe(false);
  });
});

describe("visual novelty representations", () => {
  const representation = {
    images: [
      {
        attachmentIndex: 0,
        itemIndex: 0,
        summary: "A centered product package.",
        visibleText: ["Shop now"],
        subjects: ["Product package"],
        productDepictions: ["Front-facing package"],
        composition: "Centered package with negative space.",
        colors: ["White", "Blue"],
        styles: ["Studio photograph"],
      },
    ],
  };

  it("accepts bounded observations tied to an exact attachment", () => {
    expect(
      generationVisualNoveltyRepresentationSchema.parse(representation),
    ).toEqual(representation);
  });

  it("rejects unbounded or uncontracted visual evidence", () => {
    expect(
      generationVisualNoveltyRepresentationSchema.safeParse({
        images: [{ ...representation.images[0], privateProviderDump: "no" }],
      }).success,
    ).toBe(false);
    expect(
      generationVisualNoveltyRepresentationSchema.safeParse({
        images: Array.from(
          { length: GENERATION_MAX_ITEMS_PER_REQUEST + 1 },
          () => representation.images[0],
        ),
      }).success,
    ).toBe(false);
  });
});

describe("generated output pathnames", () => {
  const workflowId = "0d6f9c1a-8b2e-4f3a-9c5d-1e2f3a4b5c6d";
  const outputId = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
  const fileId = "2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e";

  it("accepts the server-generated generated/{workflow}/{output}/{file} layout", () => {
    expect(
      generatedOutputPathnameSchema.parse(
        `generated/${workflowId}/${outputId}/${fileId}.png`,
      ),
    ).toBe(`generated/${workflowId}/${outputId}/${fileId}.png`);
  });

  it("rejects paths outside the generated prefix or safe raster set", () => {
    expect(
      generatedOutputPathnameSchema.safeParse(
        `quarantine/${workflowId}/${outputId}/${fileId}.png`,
      ).success,
    ).toBe(false);
    expect(
      generatedOutputPathnameSchema.safeParse(
        `generated/${workflowId}/${outputId}/${fileId}.svg`,
      ).success,
    ).toBe(false);
    expect(
      generatedOutputPathnameSchema.safeParse(
        `generated/${workflowId}/${fileId}.png`,
      ).success,
    ).toBe(false);
  });
});

describe("the generation launch event", () => {
  it("is the dotted namespace the outbox format promises", () => {
    expect(GENERATION_RUN_REQUESTED_EVENT_TYPE).toBe(
      "generation.run.requested",
    );
  });

  it("carries the non-secret Clerk continuation identity needed for reauthorization", () => {
    expect(
      generationRunRequestedPayloadSchema.parse({
        workflowId: "11111111-1111-4111-8111-111111111111",
        continuation: {
          clerkUserId: "user_creator",
          clerkSessionId: "sess_creator",
        },
      }),
    ).toEqual({
      workflowId: "11111111-1111-4111-8111-111111111111",
      continuation: {
        clerkUserId: "user_creator",
        clerkSessionId: "sess_creator",
      },
    });
  });

  it("does not accept a launch event without session-bound continuation identity", () => {
    expect(
      generationRunRequestedPayloadSchema.safeParse({
        workflowId: "11111111-1111-4111-8111-111111111111",
      }).success,
    ).toBe(false);
  });
});
