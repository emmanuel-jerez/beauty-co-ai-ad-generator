import { GENERATION_WORKSPACE_READINESS_ID } from "../../GenerationWorkspaceReadiness/GenerationWorkspaceReadiness";
import type { GenerationRequestReviewProps } from "../GenerationRequestPage.types";

/**
 * The primary action, last in the sequence. It sits outside the request
 * form — the optional sources step between the brief and this point is a
 * sibling of the form — and submits it through the standard `form`
 * attribute, so implicit submission from a brief field still lands here.
 * Disabled only as guidance while governed setup is incomplete; the server
 * revalidates every governed record at commit regardless.
 */
export function GenerationRequestReview({
  formId,
  isReady,
  actionLabel,
}: GenerationRequestReviewProps) {
  return (
    <div className="flex flex-wrap items-center gap-4">
      <button
        className="cursor-pointer rounded-md bg-foreground px-4 py-2 font-medium text-background disabled:cursor-not-allowed disabled:opacity-50"
        type="submit"
        form={formId}
        disabled={!isReady}
        aria-describedby={
          isReady ? undefined : GENERATION_WORKSPACE_READINESS_ID
        }
      >
        {actionLabel}
      </button>
      <ReadinessHint isVisible={!isReady} />
    </div>
  );
}

function ReadinessHint({ isVisible }: { readonly isVisible: boolean }) {
  if (!isVisible) return null;
  return (
    <p className="text-sm text-muted-foreground">
      Generation is unavailable until the setup noted above is complete.
    </p>
  );
}
