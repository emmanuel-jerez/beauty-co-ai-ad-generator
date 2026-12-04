import { describe, expect, it, vi } from "vitest";

import type {
  AssetGovernanceDao,
  AssetReviewDao,
} from "~/lib/assets/assets.types";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import type { RetryImageRepresentationResult } from "~/lib/openai/image-representation.types";

import {
  handleLibraryAction,
  type LibraryActionDeps,
} from "./library.action.server";

const NOW = new Date("2026-08-25T18:00:00.000Z");
const AUTH: AccessAuthContext = {
  userId: "22222222-2222-4222-8222-222222222222",
  email: "reviewer@example.com",
  displayName: "Rae Viewer",
  scopes: ["reviewer"],
  clerkUserId: "user_reviewer",
  clerkSessionId: "sess_reviewer",
};

function reviewRequest(
  fields: Record<string, string> = {
    assetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    decision: "approve",
  },
): Request {
  return new Request("https://app.example/library", {
    method: "POST",
    body: new URLSearchParams(fields),
  });
}

function deps(
  result: Awaited<ReturnType<AssetReviewDao["decide"]>> = {
    status: "approved",
  },
  auth: AccessAuthContext = AUTH,
  retryResult: RetryImageRepresentationResult = { status: "queued" },
  governanceResult: Awaited<ReturnType<AssetGovernanceDao["change"]>> = {
    status: "removed",
  },
): LibraryActionDeps {
  return {
    auth,
    governance: { change: vi.fn(async () => governanceResult) },
    review: { decide: vi.fn(async () => result) },
    representations: {
      retryFailed: vi.fn(async () => retryResult),
    },
    now: NOW,
  };
}

async function body(response: Response): Promise<unknown> {
  return response.json();
}

describe("Library review action", () => {
  it("passes a valid approval to the guarded write with server-owned authority", async () => {
    const actionDeps = deps();

    const response = await handleLibraryAction(reviewRequest(), actionDeps);

    expect(actionDeps.review.decide).toHaveBeenCalledExactlyOnceWith({
      assetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      actorUserId: AUTH.userId,
      decision: "approve",
      decidedAt: NOW,
    });
    expect(response.status).toBe(200);
    expect(await body(response)).toEqual({ success: true, status: "approved" });
  });

  it("accepts an administrator and a decline decision", async () => {
    const actionDeps = deps(
      { status: "rejected" },
      { ...AUTH, scopes: ["admin"] },
    );

    const response = await handleLibraryAction(
      reviewRequest({
        assetId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        decision: "reject",
      }),
      actionDeps,
    );

    expect(actionDeps.review.decide).toHaveBeenCalledWith(
      expect.objectContaining({ decision: "reject" }),
    );
    expect(await body(response)).toEqual({ success: true, status: "rejected" });
  });

  it("throws a server-side denial for a creator even when the form is valid", async () => {
    const actionDeps = deps(
      { status: "approved" },
      { ...AUTH, scopes: ["creator"] },
    );

    await expect(
      handleLibraryAction(reviewRequest(), actionDeps),
    ).rejects.toMatchObject({ status: 403 });
    expect(actionDeps.review.decide).not.toHaveBeenCalled();
  });

  it("refuses malformed form data without reaching the write", async () => {
    const actionDeps = deps();

    const response = await handleLibraryAction(
      reviewRequest({ assetId: "not-an-id", decision: "publish" }),
      actionDeps,
    );

    expect(response.status).toBe(400);
    expect(await body(response)).toEqual({
      success: false,
      error: "Choose a valid Library action.",
    });
    expect(actionDeps.review.decide).not.toHaveBeenCalled();
  });

  it("returns a stale-decision conflict without exposing row details", async () => {
    const response = await handleLibraryAction(
      reviewRequest(),
      deps({ status: "not-candidate" }),
    );

    expect(response.status).toBe(409);
    expect(await body(response)).toEqual({
      success: false,
      error: "This reference is no longer awaiting review.",
    });
  });

  it("explains when expiry already owns the original", async () => {
    const response = await handleLibraryAction(
      reviewRequest(),
      deps({ status: "original-unavailable" }),
    );

    expect(response.status).toBe(409);
    expect(await body(response)).toEqual({
      success: false,
      error:
        "The original file is already being retired and cannot be approved.",
    });
  });

  it("returns a readable error when the body is not form data", async () => {
    const request = new Request("https://app.example/library", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{",
    });

    const response = await handleLibraryAction(request, deps());

    expect(response.status).toBe(400);
    expect(await body(response)).toEqual({
      success: false,
      error: "The review submission could not be read.",
    });
  });

  it("requeues failed image enrichment under server-owned authority", async () => {
    const actionDeps = deps();
    const response = await handleLibraryAction(
      reviewRequest({
        action: "retry-image-representation",
        assetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      }),
      actionDeps,
    );

    expect(actionDeps.representations.retryFailed).toHaveBeenCalledWith({
      assetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      actorUserId: AUTH.userId,
      requestedAt: NOW,
    });
    expect(actionDeps.review.decide).not.toHaveBeenCalled();
    expect(await body(response)).toEqual({
      success: true,
      status: "image-representation-queued",
    });
  });

  it("returns a stale retry conflict without provider details", async () => {
    const response = await handleLibraryAction(
      reviewRequest({
        action: "retry-image-representation",
        assetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      }),
      deps({ status: "approved" }, AUTH, { status: "not-failed" }),
    );

    expect(response.status).toBe(409);
    expect(await body(response)).toEqual({
      success: false,
      error: "AI enrichment is no longer in a failed state.",
    });
  });

  it("removes an approved reference with server-owned actor and time", async () => {
    const actionDeps = deps();
    const response = await handleLibraryAction(
      reviewRequest({
        action: "remove-reference",
        assetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        reason: "  This guidance expired.  ",
      }),
      actionDeps,
    );

    expect(actionDeps.governance.change).toHaveBeenCalledExactlyOnceWith({
      action: "remove-reference",
      assetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      reason: "This guidance expired.",
      actorUserId: AUTH.userId,
      changedAt: NOW,
    });
    expect(actionDeps.review.decide).not.toHaveBeenCalled();
    expect(await body(response)).toEqual({ success: true, status: "removed" });
  });

  it("supersedes only with a distinct approved replacement", async () => {
    const actionDeps = deps(
      { status: "approved" },
      AUTH,
      { status: "queued" },
      { status: "superseded" },
    );
    const response = await handleLibraryAction(
      reviewRequest({
        action: "supersede-reference",
        assetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        replacementAssetId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        reason: "Use the current packaging.",
      }),
      actionDeps,
    );

    expect(actionDeps.governance.change).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "supersede-reference",
        replacementAssetId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      }),
    );
    expect(await body(response)).toEqual({
      success: true,
      status: "superseded",
    });
  });

  it("rejects an incomplete governance command before the write", async () => {
    const actionDeps = deps();
    const response = await handleLibraryAction(
      reviewRequest({
        action: "supersede-reference",
        assetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        replacementAssetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        reason: "",
      }),
      actionDeps,
    );

    expect(response.status).toBe(400);
    expect(actionDeps.governance.change).not.toHaveBeenCalled();
    expect(await body(response)).toEqual({
      success: false,
      error:
        "Provide a reason and, for supersession, a different approved replacement.",
    });
  });

  it("returns a stale replacement conflict without row details", async () => {
    const response = await handleLibraryAction(
      reviewRequest({
        action: "supersede-reference",
        assetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        replacementAssetId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        reason: "Use the current packaging.",
      }),
      deps(
        { status: "approved" },
        AUTH,
        { status: "queued" },
        { status: "replacement-not-approved" },
      ),
    );

    expect(response.status).toBe(409);
    expect(await body(response)).toEqual({
      success: false,
      error:
        "The selected replacement is no longer an active approved reference.",
    });
  });
});
