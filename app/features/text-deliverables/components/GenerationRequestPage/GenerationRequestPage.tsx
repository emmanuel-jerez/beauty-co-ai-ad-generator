import { Form } from "react-router";

import {
  composeFieldLabels,
  describeRequestIssue,
  fieldLabelsFrom,
  parseRequestIssue,
  requestIssueStep,
} from "~/features/text-deliverables/request-issues";
import type { GenerationRequestStepKey } from "~/features/text-deliverables/request-steps";
import type { TextDeliverableActionData } from "~/features/text-deliverables/workspace-action.server";

import { GenerationRequestFeedback } from "../GenerationRequestFeedback/GenerationRequestFeedback";
import type { GenerationStartFeedback } from "../GenerationRequestFeedback/GenerationRequestFeedback.types";
import { GenerationRequestStep } from "../GenerationRequestStep/GenerationRequestStep";
import { GenerationRequestStepNav } from "../GenerationRequestStepNav/GenerationRequestStepNav";
import { GenerationSourcesSection } from "../GenerationSourcesSection/GenerationSourcesSection";
import {
  GenerationWorkspaceReadiness,
  isGenerationWorkspaceReady,
} from "../GenerationWorkspaceReadiness/GenerationWorkspaceReadiness";
import { GovernedContextFields } from "../GovernedContextFields/GovernedContextFields";
import { GOVERNED_CONTEXT_FIELDS } from "../GovernedContextFields/GovernedContextFields.fields";
import { RecentGenerationRuns } from "../RecentGenerationRuns/RecentGenerationRuns";
import { GenerationRequestReview } from "./components/GenerationRequestReview";
import type { GenerationRequestPageProps } from "./GenerationRequestPage.types";

const SOURCE_FIELD_LABELS = fieldLabelsFrom({ sources: "Sources" });

const REVIEW_SUMMARY =
  "Check the steps above, then start the run. Generation happens in the background and you will be taken to the run page to follow it. Results are kept temporarily and are never added to the Library on their own.";

/**
 * The request page every standalone deliverable shares (product brief §6.4,
 * §21): the deliverable, its governed campaign context, and the creative
 * brief come first; optional sources follow; review and the primary action
 * close the sequence, with this deliverable's recent runs beside it rather
 * than beneath the brief. The source picker stays a sibling of the request
 * form because its Library search is its own form and HTML forbids nesting,
 * so the primary action also lives outside the form and names it through the
 * standard `form` attribute. Readiness and disabled states are guidance
 * only; the server authorizes and revalidates every governed record and
 * source at commit.
 */
export function GenerationRequestPage({
  formId,
  deliverable,
  workspace,
  brief,
  sources,
  runPathFor,
  actionData,
}: GenerationRequestPageProps) {
  const isReady = isGenerationWorkspaceReady(workspace);
  const feedback = startFeedbackOf(actionData);
  const labels = composeFieldLabels(
    fieldLabelsFrom(GOVERNED_CONTEXT_FIELDS),
    brief.labels,
    SOURCE_FIELD_LABELS,
  );
  const issues = (feedback?.issues ?? []).map(parseRequestIssue);
  const issuesFor = (step: GenerationRequestStepKey): string[] =>
    issues
      .filter((issue) => requestIssueStep(issue) === step)
      .map((issue) => describeRequestIssue(issue, labels));

  return (
    <main className="mx-auto w-full max-w-7xl px-6 py-12">
      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="grid content-start gap-6">
          <header className="grid gap-2">
            <h1 className="text-3xl font-semibold tracking-tight">
              {deliverable.label}
            </h1>
            <p className="text-muted-foreground">{deliverable.description}</p>
          </header>

          <GenerationWorkspaceReadiness
            products={workspace.products}
            audiences={workspace.audiences}
            funnels={workspace.funnels}
            canConfigureGeneration={workspace.canConfigureGeneration}
            deliverableLabel={deliverable.withArticle}
          />

          <GenerationRequestStepNav formId={formId} />

          <Form id={formId} method="post" className="grid gap-6">
            <input type="hidden" name="intent" value="start" />
            <GenerationRequestStep
              formId={formId}
              step="context"
              summary={`Choose the product, audience, and funnel this ${deliverable.lowerLabel} is for. Only active options appear here.`}
              issues={issuesFor("context")}
            >
              <GovernedContextFields
                products={workspace.products}
                audiences={workspace.audiences}
                funnels={workspace.funnels}
              />
            </GenerationRequestStep>
            <GenerationRequestStep
              formId={formId}
              step="brief"
              summary={brief.summary}
              issues={issuesFor("brief")}
            >
              {brief.fields}
            </GenerationRequestStep>
          </Form>

          <GenerationRequestStep
            formId={formId}
            step="sources"
            summary={sources.guidance}
            issues={issuesFor("sources")}
          >
            <GenerationSourcesSection
              formId={formId}
              library={workspace.library}
              workflowInputs={workspace.workflowInputs}
              upload={workspace.upload}
              defaultPurpose={sources.defaultPurpose}
            />
          </GenerationRequestStep>

          <GenerationRequestStep
            formId={formId}
            step="review"
            summary={REVIEW_SUMMARY}
          >
            <GenerationRequestFeedback
              formId={formId}
              feedback={feedback}
              labels={labels}
            />
            <GenerationRequestReview
              formId={formId}
              isReady={isReady}
              actionLabel={`Generate ${deliverable.lowerLabel}`}
            />
          </GenerationRequestStep>
        </div>

        <RecentGenerationRuns
          lowerLabel={deliverable.lowerLabel}
          rows={workspace.recentWorkflows}
          runPathFor={runPathFor}
        />
      </div>
    </main>
  );
}

/** Only a refused start is this page's feedback; search answers belong to the picker. */
function startFeedbackOf(
  actionData: TextDeliverableActionData | undefined,
): GenerationStartFeedback | undefined {
  return actionData !== undefined &&
    !actionData.success &&
    actionData.intent === "start"
    ? actionData
    : undefined;
}
