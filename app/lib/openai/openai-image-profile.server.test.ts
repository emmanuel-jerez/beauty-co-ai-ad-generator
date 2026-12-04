import { inspect } from "node:util";

import * as Redacted from "effect/Redacted";
import { describe, expect, it, vi } from "vitest";

import {
  imageRepresentationJobIdSchema,
  type ImageVisualProfile,
} from "~/schemas/image-representation";
import { outboxIdempotencyKeySchema } from "~/schemas/outbox";

import { OpenAIImageProfileError } from "./image-representation-errors.server";
import {
  CURRENT_IMAGE_REPRESENTATION,
  type ImageRepresentationExecutionContract,
} from "./image-representation-policy";
import { createOpenAIImageProfileProvider } from "./openai-image-profile.server";
import type {
  GeneratedImageRepresentation,
  ImageProfileProvider,
} from "./image-representation.types";

const API_KEY = "sk-provider-boundary-sentinel-never-log";
const JOB_ID = imageRepresentationJobIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const OPERATION_ID = outboxIdempotencyKeySchema.parse(
  `asset.image_representation.requested:${JOB_ID}:0`,
);
const TEST_CONTRACT = {
  ...CURRENT_IMAGE_REPRESENTATION,
  representationVersion: "visual-profile-provider-test-v1",
  imageDetail: "low",
  maxOutputTokens: 321,
} as const satisfies ImageRepresentationExecutionContract;
const PROFILE: ImageVisualProfile = {
  visibleText: [{ text: "Hydrate", confidence: "high" }],
  subjects: [{ description: "A product bottle", confidence: "high" }],
  products: [{ description: "Skincare bottle", confidence: "medium" }],
  composition: {
    summary: "Centered pack shot",
    focalPoint: "Bottle",
    layout: "Portrait",
    confidence: "high",
  },
  colors: [{ description: "Warm cream", hex: "#f0e5d8", confidence: "high" }],
  styles: [{ description: "Minimal studio", confidence: "medium" }],
  creativeSignals: {
    funnelStages: ["consideration"],
    themes: ["hydration"],
    callsToAction: [],
    confidence: "medium",
  },
  uncertaintyNotes: ["The exact product variant is not legible."],
};

function completedResponse(
  content: unknown = { type: "output_text", text: JSON.stringify(PROFILE) },
): Response {
  return Response.json({
    id: "resp_profile_123",
    model: "gpt-vision-evaluated-2026-08",
    status: "completed",
    output: [{ type: "message", content: [content] }],
    usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 },
  });
}

function provider(fetch: typeof globalThis.fetch): ImageProfileProvider {
  return createOpenAIImageProfileProvider({
    config: {
      apiKey: Redacted.make(API_KEY),
      model: "gpt-vision-evaluated-2026-08",
    },
    fetch,
  });
}

async function analyze(
  fetch: typeof globalThis.fetch,
): Promise<GeneratedImageRepresentation> {
  return provider(fetch).analyze({
    jobId: JOB_ID,
    contract: TEST_CONTRACT,
    operationId: OPERATION_ID,
    imageBytes: new Uint8Array([1, 2, 3]),
    contentType: "image/webp",
    signal: new AbortController().signal,
  });
}

async function providerFailure(
  fetch: typeof globalThis.fetch,
): Promise<OpenAIImageProfileError> {
  try {
    await analyze(fetch);
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(OpenAIImageProfileError);
    if (error instanceof OpenAIImageProfileError) return error;
    throw error;
  }
  throw new Error("expected provider analysis to fail");
}

describe("OpenAI image-profile boundary", () => {
  it("sends only an inline safe raster under a strict, non-stored schema", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      completedResponse(),
    );

    const result = await analyze(fetch);

    expect(result).toEqual({
      responseId: "resp_profile_123",
      model: "gpt-vision-evaluated-2026-08",
      profile: PROFILE,
      usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
    });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      `Bearer ${API_KEY}`,
    );
    expect(new Headers(init?.headers).get("Idempotency-Key")).toBe(
      OPERATION_ID,
    );
    const request: unknown = JSON.parse(String(init?.body));
    expect(request).toMatchObject({
      store: false,
      model: "gpt-vision-evaluated-2026-08",
      max_output_tokens: TEST_CONTRACT.maxOutputTokens,
      metadata: {
        representation_version: TEST_CONTRACT.representationVersion,
      },
    });
    expect(request).not.toHaveProperty("file_id");
    expect(inspect(request, { depth: null })).not.toContain("blob.vercel");
    expect(inspect(request, { depth: null })).toContain(
      "data:image/webp;base64,AQID",
    );
    expect(request).toMatchObject({
      text: { format: { type: "json_schema", strict: true } },
      input: [
        expect.anything(),
        {
          content: expect.arrayContaining([
            expect.objectContaining({
              type: "input_image",
              detail: TEST_CONTRACT.imageDetail,
            }),
          ]),
        },
      ],
    });
  });

  it("treats a refusal as a visible terminal provider outcome", async () => {
    const error = await providerFailure(
      vi.fn(async () =>
        completedResponse({ type: "refusal", refusal: "provider detail" }),
      ),
    );

    expect(error).toMatchObject({
      classification: "terminal",
      code: "provider_refusal",
    });
    expect(error.message).not.toContain("provider detail");
  });

  it("treats an incomplete structured result as terminal", async () => {
    const error = await providerFailure(
      vi.fn(async () =>
        Response.json({
          id: "resp_incomplete",
          model: "gpt-vision-evaluated-2026-08",
          status: "incomplete",
          output: [],
          usage: null,
        }),
      ),
    );

    expect(error).toMatchObject({
      classification: "terminal",
      code: "incomplete",
    });
  });

  it.each([
    [429, "transient", "rate_limited"],
    [500, "transient", "provider_server"],
    [400, "terminal", "provider_request"],
  ] as const)(
    "classifies HTTP %i without exposing the provider body",
    async (status, classification, code) => {
      const error = await providerFailure(
        vi.fn(
          async () => new Response(`provider secret ${API_KEY}`, { status }),
        ),
      );

      expect(error).toMatchObject({ classification, code });
      expect(inspect(error, { depth: null })).not.toContain(API_KEY);
    },
  );

  it.each([
    ["unreadable JSON", new Response("{", { status: 200 })],
    [
      "schema-invalid output",
      completedResponse({ type: "output_text", text: "{}" }),
    ],
  ])("classifies %s as a retryable invalid response", async (_, response) => {
    const error = await providerFailure(vi.fn(async () => response));

    expect(error).toMatchObject({
      classification: "transient",
      code: "invalid_response",
    });
  });

  it("classifies a recognized connection failure as transient", async () => {
    const error = await providerFailure(
      vi.fn(async () => Promise.reject(new TypeError("fetch failed"))),
    );

    expect(error).toMatchObject({
      classification: "transient",
      code: "transport",
    });
  });

  it("classifies an aborted request as a transient deadline", async () => {
    const controller = new AbortController();
    controller.abort();
    const imageProvider = provider(
      vi.fn(async () =>
        Promise.reject(new DOMException("aborted", "AbortError")),
      ),
    );

    await expect(
      imageProvider.analyze({
        jobId: JOB_ID,
        contract: TEST_CONTRACT,
        operationId: OPERATION_ID,
        imageBytes: new Uint8Array([1]),
        contentType: "image/png",
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ classification: "transient", code: "deadline" });
  });

  it("does not relabel an unknown implementation error as provider state", async () => {
    const defect = new Error("unexpected implementation bug");

    await expect(
      analyze(vi.fn(async () => Promise.reject(defect))),
    ).rejects.toBe(defect);
  });
});
