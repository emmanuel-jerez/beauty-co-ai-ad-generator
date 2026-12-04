import * as ConfigProvider from "effect/ConfigProvider";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_STORAGE_QUARANTINE_TTL_HOURS,
  DEFAULT_STORAGE_UPLOAD_MAX_BYTES,
} from "./storage-policy";
import { parseStoragePolicy, readStoragePolicy } from "./storage-policy.server";

/**
 * What a deployment may say about uploads, and what it is told when it says
 * something the processor cannot honour. Read through the same provider seam
 * every other configuration module uses, so these assertions cover the reader
 * production runs rather than a test-only path.
 */

function messageFrom(load: () => unknown): string {
  try {
    load();
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected the load to fail");
}

describe("storage policy", () => {
  it("uses documented defaults when deployment config is absent", () => {
    const policy = parseStoragePolicy({});

    expect(policy.maximumUploadSizeInBytes).toBe(
      DEFAULT_STORAGE_UPLOAD_MAX_BYTES,
    );
    expect(policy.quarantineTtlMs).toBe(
      DEFAULT_STORAGE_QUARANTINE_TTL_HOURS * 60 * 60 * 1_000,
    );
    expect(policy.allowedContentTypes).toContain("image/svg+xml");
  });

  it("accepts a restricted, de-duplicated deployment allowlist", () => {
    const policy = parseStoragePolicy({
      STORAGE_ALLOWED_UPLOAD_CONTENT_TYPES: "image/png, image/jpeg, image/png",
      STORAGE_UPLOAD_MAX_BYTES: "1024",
      STORAGE_QUARANTINE_TTL_HOURS: "6",
    });

    expect(policy.allowedContentTypes).toEqual(["image/png", "image/jpeg"]);
    expect(policy.maximumUploadSizeInBytes).toBe(1024);
    expect(policy.quarantineTtlMs).toBe(6 * 60 * 60 * 1_000);
  });

  it("reads an empty entry as unset, so a blanked variable takes its default", () => {
    const policy = parseStoragePolicy({
      STORAGE_ALLOWED_UPLOAD_CONTENT_TYPES: "",
      STORAGE_UPLOAD_MAX_BYTES: "",
      STORAGE_QUARANTINE_TTL_HOURS: "",
    });

    expect(policy.maximumUploadSizeInBytes).toBe(
      DEFAULT_STORAGE_UPLOAD_MAX_BYTES,
    );
    expect(policy.allowedContentTypes).toContain("image/svg+xml");
  });

  it("rejects formats the processor cannot validate", () => {
    // One typo fails the whole variable rather than narrowing the allowlist to
    // whatever happened to be spelled correctly.
    expect(
      messageFrom(() =>
        parseStoragePolicy({
          STORAGE_ALLOWED_UPLOAD_CONTENT_TYPES: "image/png, application/pdf",
        }),
      ),
    ).toContain(
      "STORAGE_ALLOWED_UPLOAD_CONTENT_TYPES: must list only content types the in-house processor supports",
    );
  });

  it.each([
    ["STORAGE_UPLOAD_MAX_BYTES", "0"],
    ["STORAGE_UPLOAD_MAX_BYTES", "1.5"],
    ["STORAGE_UPLOAD_MAX_BYTES", "-1"],
    ["STORAGE_QUARANTINE_TTL_HOURS", "forever"],
    // Present, not empty, and not a number: an operator who set a variable to
    // whitespace hears about it rather than silently getting the default.
    ["STORAGE_QUARANTINE_TTL_HOURS", "   "],
  ])("rejects invalid %s", (name, value) => {
    expect(() => parseStoragePolicy({ [name]: value })).toThrow(
      /positive integer/u,
    );
  });

  it("reports every bad variable in one error, and names where they live", () => {
    // The reader of this message is trying to make a deploy work, so it names
    // each variable and what was expected of it, and points at where the values
    // belong. None of them is a secret, and none of the values appear.
    expect(
      messageFrom(() =>
        parseStoragePolicy({
          STORAGE_UPLOAD_MAX_BYTES: "lots",
          STORAGE_QUARANTINE_TTL_HOURS: "-3",
        }),
      ),
    ).toBe(
      "Invalid storage policy — STORAGE_UPLOAD_MAX_BYTES: must be a positive integer; " +
        "STORAGE_QUARANTINE_TTL_HOURS: must be a positive integer number of hours. " +
        "These are non-sensitive deployment values: set them in .env locally, or in " +
        "the Vercel project's environment variables when deployed.",
    );
  });

  it("never echoes the value it rejected", () => {
    const typo = "imag/pngg";

    expect(
      messageFrom(() =>
        parseStoragePolicy({ STORAGE_ALLOWED_UPLOAD_CONTENT_TYPES: typo }),
      ),
    ).not.toContain(typo);
  });

  it("accepts any provider, not only an environment-shaped one", () => {
    // The accessor production calls supplies the process provider, which is
    // also what hydrates `.env`; nothing about this parser depends on that
    // being the source.
    const policy = readStoragePolicy(
      ConfigProvider.fromJson({ STORAGE_UPLOAD_MAX_BYTES: "2048" }),
    );

    expect(policy.maximumUploadSizeInBytes).toBe(2048);
  });
});
