import { afterEach, describe, expect, it, vi } from "vitest";

import {
  GENERATION_BLOB_OPERATION_TIMEOUT_MS,
  GENERATION_PROVIDER_OPERATION_TIMEOUT_MS,
  createGenerationOperationBoundary,
} from "./operation-boundary.server";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("generation operation boundary", () => {
  it("issues a fresh workflow-owned deadline for each external operation", () => {
    const signals = [
      new AbortController().signal,
      new AbortController().signal,
      new AbortController().signal,
    ];
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementationOnce(() => signals[0] ?? new AbortController().signal)
      .mockImplementationOnce(() => signals[1] ?? new AbortController().signal)
      .mockImplementationOnce(() => signals[2] ?? new AbortController().signal);
    const now = new Date("2026-09-01T20:00:00.000Z");
    const boundary = createGenerationOperationBoundary({ now: () => now });

    expect(boundary.now()).toBe(now);
    expect(boundary.providerSignal()).toBe(signals[0]);
    expect(boundary.providerSignal()).toBe(signals[1]);
    expect(boundary.blobSignal()).toBe(signals[2]);
    expect(timeout.mock.calls).toEqual([
      [GENERATION_PROVIDER_OPERATION_TIMEOUT_MS],
      [GENERATION_PROVIDER_OPERATION_TIMEOUT_MS],
      [GENERATION_BLOB_OPERATION_TIMEOUT_MS],
    ]);
  });

  it.each([0, -1, 1.5, Number.NaN])(
    "rejects an invalid timeout of %s",
    (providerTimeoutMs) => {
      expect(() =>
        createGenerationOperationBoundary({ providerTimeoutMs }),
      ).toThrow("positive integers");
    },
  );
});
