import React from "react";
import { Form, Link, redirect, useRevalidator } from "react-router";

import type { Route } from "./+types/generation-workflow";
import { requireAccessAuth } from "~/lib/auth/access-scopes.server";
import { getDatabase } from "~/lib/db/client.server";
import {
  loadGenerationWorkflow,
  type GenerationWorkflowReadModel,
} from "~/lib/generation/workspace.server";
import { requestGenerationCancellation } from "~/lib/generation/lifecycle.server";
import { privateNoStoreHeaders } from "~/lib/routing/server-timing.server";
import { createBlobGateway } from "~/lib/storage/blob.server";
import { getBlobOidcCredentials } from "~/lib/storage/storage-env.server";
import { generationWorkflowIdSchema } from "~/schemas/generation";

export function meta(): Array<{ title: string }> {
  return [{ title: "Generation run · Beauty Co. Creative Workspace" }];
}

export function headers({
  loaderHeaders,
}: Route.HeadersArgs): Record<string, string> {
  return privateNoStoreHeaders(loaderHeaders);
}

export function loader({
  params,
  context,
}: Route.LoaderArgs): Promise<GenerationWorkflowReadModel> {
  const workflowId = generationWorkflowIdSchema.safeParse(params.workflowId);
  if (!workflowId.success) {
    throw new Response("Generation workflow not found.", { status: 404 });
  }
  return loadGenerationWorkflow(
    getDatabase(),
    createBlobGateway(getBlobOidcCredentials()),
    requireAccessAuth(context),
    workflowId.data,
    new Date(),
  );
}

export async function action({
  params,
  context,
}: Route.ActionArgs): Promise<Response> {
  const workflowId = generationWorkflowIdSchema.safeParse(params.workflowId);
  if (!workflowId.success)
    throw new Response("Generation workflow not found.", { status: 404 });
  const auth = requireAccessAuth(context);
  // Ownership is rechecked by the private read before the state mutation.
  await loadGenerationWorkflow(
    getDatabase(),
    createBlobGateway(getBlobOidcCredentials()),
    auth,
    workflowId.data,
    new Date(),
  );
  await requestGenerationCancellation(getDatabase(), {
    workflowId: workflowId.data,
    cancellationActorUserId: auth.userId,
    now: new Date(),
  });
  return redirect(`/generation/${workflowId.data}`);
}

export default function GenerationWorkflowPage({
  loaderData,
}: Route.ComponentProps) {
  const { revalidate } = useRevalidator();
  const active = ["queued", "running", "cancel-requested"].includes(
    loaderData.workflow.status,
  );
  React.useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => void revalidate(), 3_000);
    return () => window.clearInterval(timer);
  }, [active, revalidate]);
  const accepted = loaderData.attempts.find(
    (attempt) => attempt.status === "accepted",
  );
  const acceptedOutput =
    accepted === undefined
      ? undefined
      : loaderData.outputs.find(
          (output) => output.generationAttemptId === accepted.id,
        );

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-6 py-12">
      <header className="grid gap-2">
        <Link className="w-fit text-sm underline" to="/generation">
          Back to generation
        </Link>
        <h1 className="text-3xl font-semibold tracking-tight">
          {loaderData.workflow.deliverableKind} generation
        </h1>
        <p role="status" className="text-lg">
          {loaderData.workflow.status}
        </p>
        {loaderData.workflow.failureCode ? (
          <p className="text-sm text-destructive">
            Failure classification: {loaderData.workflow.failureCode}
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Workflow {loaderData.workflow.id}
        </p>
        {active ? (
          <Form method="post">
            <button
              type="submit"
              className="cursor-pointer rounded-md border border-border px-3 py-1.5 text-sm"
            >
              Cancel generation
            </button>
          </Form>
        ) : null}
      </header>

      <section className="grid gap-3" aria-labelledby="progress-heading">
        <h2 id="progress-heading" className="text-xl font-semibold">
          Durable progress
        </h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <Metric label="Attempts" value={String(loaderData.attempts.length)} />
          <Metric
            label="Provider operations"
            value={String(loaderData.providerOperations.length)}
          />
          <Metric
            label="Selected sources"
            value={String(loaderData.sources.length)}
          />
        </div>
        <ol className="grid gap-2">
          {loaderData.attempts.map((attempt) => (
            <li
              key={attempt.id}
              className="rounded-md border border-border p-3 text-sm"
            >
              <div className="flex justify-between">
                <span>Attempt {attempt.attemptNumber}</span>
                <span>{attempt.status}</span>
              </div>
              <p className="mt-2 text-muted-foreground">
                {attempt.candidateDirection.summary}
              </p>
              {attempt.evaluation ? (
                <p className="mt-2">
                  Quality {Math.round(attempt.evaluation.qualityScore * 100)}% ·
                  brand{" "}
                  {attempt.evaluation.brandSafetyPassed ? "passed" : "failed"} ·
                  claims{" "}
                  {attempt.evaluation.claimsCompliancePassed
                    ? "passed"
                    : "failed"}
                </p>
              ) : null}
            </li>
          ))}
        </ol>
      </section>

      <section className="grid gap-3" aria-labelledby="output-heading">
        <h2 id="output-heading" className="text-xl font-semibold">
          Accepted output
        </h2>
        {acceptedOutput ? (
          <>
            <pre className="max-h-[40rem] overflow-auto whitespace-pre-wrap rounded-md border border-border bg-muted p-4 text-sm">
              {JSON.stringify(acceptedOutput.content, null, 2)}
            </pre>
            <div className="grid gap-4 sm:grid-cols-2">
              {loaderData.files
                .filter((file) => file.generationOutputId === acceptedOutput.id)
                .map((file) => (
                  <img
                    key={file.id}
                    src={file.read.url}
                    width={file.pixelWidth}
                    height={file.pixelHeight}
                    alt={`Generated creative${file.itemIndex === null ? "" : ` item ${String(file.itemIndex + 1)}`}`}
                    className="h-auto w-full rounded-md border border-border"
                  />
                ))}
            </div>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            No attempt has cleared every gate yet. Rejected attempts remain
            above as avoidance evidence.
          </p>
        )}
      </section>

      <details className="rounded-md border border-border p-4">
        <summary className="cursor-pointer font-medium">
          Provider provenance
        </summary>
        <ul className="mt-3 grid gap-2 text-xs">
          {loaderData.providerOperations.map((operation) => (
            <li key={operation.operationId} className="break-all">
              {operation.kind} · {operation.status} · route version{" "}
              {operation.modelRouteVersionId}
              {operation.providerResponseId
                ? ` · response ${operation.providerResponseId}`
                : ""}
            </li>
          ))}
        </ul>
      </details>
    </main>
  );
}

function Metric({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}) {
  return (
    <div className="rounded-md border border-border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold">{value}</p>
    </div>
  );
}
