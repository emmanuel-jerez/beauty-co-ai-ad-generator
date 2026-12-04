import type {
  AssetGovernanceDao,
  AssetGovernanceResult,
  AssetReviewDao,
  AssetReviewResult,
} from "~/lib/assets/assets.types";
import { canReviewLibrary } from "~/lib/assets/library-permissions";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import {
  assetGovernanceSubmissionSchema,
  assetReviewSubmissionSchema,
} from "~/schemas/asset";
import { imageRepresentationRetrySubmissionSchema } from "~/schemas/image-representation";
import type {
  ImageRepresentationDao,
  RetryImageRepresentationResult,
} from "~/lib/openai/image-representation.types";

import type { LibraryActionData } from "./library.types";

export interface LibraryActionDeps {
  readonly auth: AccessAuthContext;
  readonly governance: AssetGovernanceDao;
  readonly review: AssetReviewDao;
  readonly representations: Pick<ImageRepresentationDao, "retryFailed">;
  readonly now: Date;
}

/** Decide one candidate's Library membership from verified server authority. */
export async function handleLibraryAction(
  request: Request,
  deps: LibraryActionDeps,
): Promise<Response> {
  if (!canReviewLibrary(deps.auth.scopes)) {
    throw new Response(
      "Only a reviewer or administrator may govern the Library.",
      {
        status: 403,
        headers: { "Cache-Control": "private, no-store" },
      },
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return actionResponse(
      { success: false, error: "The review submission could not be read." },
      400,
    );
  }

  const fields = Object.fromEntries(formData);
  const retry = imageRepresentationRetrySubmissionSchema.safeParse(fields);
  if (retry.success) {
    const result: RetryImageRepresentationResult =
      await deps.representations.retryFailed({
        assetId: retry.data.assetId,
        actorUserId: deps.auth.userId,
        requestedAt: deps.now,
      });
    switch (result.status) {
      case "queued":
        return actionResponse(
          { success: true, status: "image-representation-queued" },
          200,
        );
      case "not-failed":
        return actionResponse(
          {
            success: false,
            error: "AI enrichment is no longer in a failed state.",
          },
          409,
        );
      case "not-eligible":
        return actionResponse(
          {
            success: false,
            error: "This reference is no longer eligible for AI enrichment.",
          },
          409,
        );
    }
  }

  const governance = assetGovernanceSubmissionSchema.safeParse(fields);
  if (governance.success) {
    const result: AssetGovernanceResult = await deps.governance.change({
      ...governance.data,
      actorUserId: deps.auth.userId,
      changedAt: deps.now,
    });
    switch (result.status) {
      case "removed":
      case "superseded":
        return actionResponse({ success: true, status: result.status }, 200);
      case "not-approved":
        return actionResponse(
          {
            success: false,
            error: "This reference is no longer an active approved reference.",
          },
          409,
        );
      case "replacement-not-approved":
        return actionResponse(
          {
            success: false,
            error:
              "The selected replacement is no longer an active approved reference.",
          },
          409,
        );
      case "same-reference":
        return actionResponse(
          {
            success: false,
            error: "Choose a different approved reference as the replacement.",
          },
          400,
        );
    }
  }

  if (
    fields["action"] === "remove-reference" ||
    fields["action"] === "supersede-reference"
  ) {
    return actionResponse(
      {
        success: false,
        error:
          "Provide a reason and, for supersession, a different approved replacement.",
      },
      400,
    );
  }

  const parsed = assetReviewSubmissionSchema.safeParse(fields);
  if (!parsed.success) {
    return actionResponse(
      { success: false, error: "Choose a valid Library action." },
      400,
    );
  }

  const result: AssetReviewResult = await deps.review.decide({
    assetId: parsed.data.assetId,
    actorUserId: deps.auth.userId,
    decision: parsed.data.decision,
    decidedAt: deps.now,
  });

  switch (result.status) {
    case "approved":
    case "rejected":
      return actionResponse({ success: true, status: result.status }, 200);
    case "not-candidate":
      return actionResponse(
        {
          success: false,
          error: "This reference is no longer awaiting review.",
        },
        409,
      );
    case "original-unavailable":
      return actionResponse(
        {
          success: false,
          error:
            "The original file is already being retired and cannot be approved.",
        },
        409,
      );
  }
}

function actionResponse(body: LibraryActionData, status: number): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}
