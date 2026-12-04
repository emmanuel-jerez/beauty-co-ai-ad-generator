import React from "react";
import { waitUntil } from "@vercel/functions";
import { Form, Link, data, useFetcher, useRevalidator } from "react-router";
import type { UNSAFE_DataWithResponseInit as DataWithResponseInit } from "react-router";
import clsx from "clsx";
import { ZodError } from "zod";

import type { Route } from "./+types/generation";
import { AssetUploader } from "~/components/AssetUploader/AssetUploader";
import {
  parseGenerationDeliverableKind,
  WORKFLOW_DELIVERABLES,
} from "~/features/workflows/workflow-deliverables";
import { requireAccessAuth } from "~/lib/auth/access-scopes.server";
import { getDatabase } from "~/lib/db/client.server";
import { dispatchImmediateGenerationLaunch } from "~/lib/generation/launch-dispatch.server";
import { commitGenerationRequest } from "~/lib/generation/request.server";
import { searchGenerationLibrary } from "~/lib/generation/search.server";
import {
  loadGenerationWorkspace,
  type GenerationWorkspaceData,
} from "~/lib/generation/workspace.server";
import { logFailure } from "~/lib/observability/failure-log.server";
import { privateNoStoreHeaders } from "~/lib/routing/server-timing.server";
import { getStoragePolicy } from "~/lib/storage/storage-policy.server";
import {
  generationSourceSelectionSchema,
  generationSourcePurposeSchema,
  GENERATION_DELIVERABLE_KINDS,
  type GenerationSourcePurpose,
  type GenerationSourceSelection,
} from "~/schemas/generation";

export function meta(): Array<{ title: string }> {
  return [{ title: "Generation workspace · Beauty Co. Creative Workspace" }];
}

export function headers({
  loaderHeaders,
}: Route.HeadersArgs): Record<string, string> {
  return privateNoStoreHeaders(loaderHeaders);
}

interface GenerationWorkspaceLoaderData extends GenerationWorkspaceData {
  readonly upload: {
    readonly allowedContentTypes: ReturnType<
      typeof getStoragePolicy
    >["allowedContentTypes"];
    readonly maximumSizeInBytes: number;
  };
}

export async function loader({
  context,
}: Route.LoaderArgs): Promise<GenerationWorkspaceLoaderData> {
  const auth = requireAccessAuth(context);
  const workspace = await loadGenerationWorkspace(getDatabase(), auth);
  const policy = getStoragePolicy();
  return {
    ...workspace,
    upload: {
      allowedContentTypes: policy.allowedContentTypes,
      maximumSizeInBytes: policy.maximumUploadSizeInBytes,
    },
  };
}

type GenerationActionData =
  | {
      readonly success: true;
      readonly intent: "search";
      readonly results: Awaited<ReturnType<typeof searchGenerationLibrary>>;
    }
  | {
      readonly success: false;
      readonly intent: "search" | "start";
      readonly error: string;
    };

export async function action({
  request,
  context,
}: Route.ActionArgs): Promise<
  DataWithResponseInit<GenerationActionData> | Response
> {
  const auth = requireAccessAuth(context);
  const form = await request.formData();
  const intent = form.get("intent");
  if (intent === "search") {
    try {
      const results = await searchGenerationLibrary(
        getDatabase(),
        auth,
        { query: form.get("query"), maxResults: 10 },
        request.signal,
      );
      return data(
        { success: true as const, intent: "search" as const, results },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    } catch (error: unknown) {
      if (error instanceof Response) throw error;
      if (generationActionErrorStatus(error) !== null) {
        return data(
          {
            success: false as const,
            intent: "search" as const,
            error: "Enter a valid search query.",
          },
          { status: 400, headers: { "Cache-Control": "private, no-store" } },
        );
      }
      logFailure({
        scope: "generation/library-search",
        summary: "library search failed",
        error,
      });
      return data(
        {
          success: false as const,
          intent: "search" as const,
          error: "Library search is unavailable.",
        },
        { status: 503, headers: { "Cache-Control": "private, no-store" } },
      );
    }
  }

  try {
    const sources = json(form, "sources");
    const briefContext = json(form, "briefContext");
    const db = getDatabase();
    const committed = await commitGenerationRequest(
      db,
      auth,
      {
        productId: required(form, "productId"),
        audienceId: required(form, "audienceId"),
        funnelId: required(form, "funnelId"),
        briefContext,
        sources,
      },
      new Date(),
    );
    const background = dispatchImmediateGenerationLaunch(db).catch(
      (error: unknown) => {
        logFailure({
          scope: "generation/request-launch",
          summary:
            "immediate generation launch failed; scheduled recovery remains pending",
          error,
        });
      },
    );
    try {
      waitUntil(background);
    } catch (error: unknown) {
      logFailure({
        scope: "generation/request-launch",
        summary: "request-scoped background registration was unavailable",
        error,
      });
    }
    return new Response(null, {
      status: 303,
      headers: {
        Location: `/generation/${committed.workflowId}`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error: unknown) {
    if (error instanceof Response) throw error;
    if (generationActionErrorStatus(error) === null) throw error;
    return data(
      {
        success: false as const,
        intent: "start" as const,
        error:
          "The request was not committed. Check the structured brief and selected sources.",
      },
      { status: 400, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}

class GenerationFormError extends Error {}

export function generationActionErrorStatus(error: unknown): 400 | null {
  return error instanceof GenerationFormError || error instanceof ZodError
    ? 400
    : null;
}

function required(form: FormData, key: string): string {
  const value = form.get(key);
  if (typeof value !== "string" || value.trim() === "") {
    throw new GenerationFormError(`${key} is required`);
  }
  return value;
}

function json(form: FormData, key: string): unknown {
  try {
    return JSON.parse(required(form, key));
  } catch (error: unknown) {
    if (error instanceof GenerationFormError) throw error;
    throw new GenerationFormError(`${key} must be valid JSON`);
  }
}

const inputClass =
  "rounded-md border border-border bg-background px-3 py-2 text-sm";
const PURPOSES: readonly GenerationSourcePurpose[] = [
  "benchmark_reference",
  "product_visual",
  "brand_asset",
  "supporting_material",
];

export default function GenerationWorkspace({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const { revalidate } = useRevalidator();
  const search = useFetcher<typeof action>();
  const [selected, setSelected] = React.useState<GenerationSourceSelection[]>(
    [],
  );
  const [paste, setPaste] = React.useState("");
  const [pastePurpose, setPastePurpose] =
    React.useState<GenerationSourcePurpose>("supporting_material");
  const [brief, setBrief] = React.useState(() =>
    JSON.stringify(briefExample("advertorial"), null, 2),
  );

  const add = React.useCallback((source: GenerationSourceSelection) => {
    const parsed = generationSourceSelectionSchema.parse(source);
    setSelected((current) =>
      current.some(
        (one) =>
          one.kind === parsed.kind &&
          "assetId" in one &&
          "assetId" in parsed &&
          one.assetId === parsed.assetId,
      )
        ? current
        : [...current, parsed],
    );
  }, []);
  const submittedSources: GenerationSourceSelection[] = [
    ...selected,
    ...(paste.trim() === ""
      ? []
      : [
          {
            kind: "pasted_text" as const,
            text: paste.trim(),
            purpose: pastePurpose,
          },
        ]),
  ];
  const searchData =
    search.data && "intent" in search.data && search.data.intent === "search"
      ? search.data
      : undefined;

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-10 px-6 py-12">
      <header className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-semibold tracking-tight">
            Legacy generation editor
          </h1>
          {loaderData.canConfigureGeneration ? (
            <Link className="underline" to="/generation/configuration">
              Configure generation
            </Link>
          ) : null}
        </div>
        <p className="text-muted-foreground">
          This structured JSON editor remains available for existing links and
          diagnostics. Start new work in a deliverable workspace.
        </p>
        <DeliverableWorkspaceLinks />
        {actionData && actionData.intent === "start" && !actionData.success ? (
          <p role="alert" className="text-sm text-destructive">
            {actionData.error}
          </p>
        ) : null}
      </header>

      <section className="grid gap-4" aria-labelledby="source-heading">
        <h2 id="source-heading" className="text-xl font-semibold">
          Sources
        </h2>
        <search.Form method="post" className="flex gap-2">
          <input type="hidden" name="intent" value="search" />
          <input
            className={clsx(inputClass, "flex-1")}
            name="query"
            aria-label="Semantic Library search"
            placeholder="Search approved Library references"
            required
          />
          <button
            className="cursor-pointer rounded-md border border-border px-3 text-sm"
            type="submit"
          >
            Search
          </button>
        </search.Form>
        {searchData?.success ? (
          <div className="grid gap-2">
            <h3 className="font-medium">Semantic results</h3>
            {searchData.results.map((row) => (
              <SourceRow
                key={row.assetId}
                name={`${row.name} · ${Math.round((row.score ?? 0) * 100)}%`}
                onAdd={(purpose) =>
                  add({
                    kind: "library_reference",
                    assetId: row.assetId,
                    purpose,
                    selectionMethod: "semantic_search",
                  })
                }
              />
            ))}
          </div>
        ) : null}
        {searchData && !searchData.success ? (
          <p role="status" className="text-sm text-muted-foreground">
            {searchData.error}
          </p>
        ) : null}

        <div className="grid gap-4 md:grid-cols-2">
          <div className="grid content-start gap-2">
            <h3 className="font-medium">Approved Library</h3>
            {loaderData.library.map((row) => (
              <SourceRow
                key={row.id}
                name={row.name}
                onAdd={(purpose) =>
                  add({
                    kind: "library_reference",
                    assetId: row.id,
                    purpose,
                    selectionMethod: "exact",
                  })
                }
              />
            ))}
          </div>
          <div className="grid content-start gap-2">
            <h3 className="font-medium">Temporary workflow uploads</h3>
            {loaderData.workflowInputs.map((row) => (
              <SourceRow
                key={row.id}
                name={`${row.name} · ${row.processingStatus}`}
                disabled={row.processingStatus !== "ready"}
                onAdd={(purpose) =>
                  add({ kind: "workflow_input", assetId: row.id, purpose })
                }
              />
            ))}
          </div>
        </div>
        <AssetUploader
          purpose="workflow_input"
          heading="Upload a temporary workflow source"
          description="This file uses the same private quarantine and validation path as Library ingestion, but it stays temporary, cannot enter Library review or File Search, and becomes scoped when committed to one run."
          policy={loaderData.upload}
          onUploadSettled={() => void revalidate()}
        />
        <label className="grid gap-1 text-sm">
          <span>Pasted reference text (optional)</span>
          <textarea
            className={clsx(inputClass, "min-h-28")}
            maxLength={20_000}
            value={paste}
            onChange={(event) => setPaste(event.currentTarget.value)}
          />
        </label>
        <label className="grid gap-1 text-sm">
          <span>Pasted text purpose</span>
          <select
            className={inputClass}
            value={pastePurpose}
            onChange={(event) =>
              setPastePurpose(
                generationSourcePurposeSchema.parse(event.currentTarget.value),
              )
            }
          >
            {PURPOSES.map((purpose) => (
              <option key={purpose}>{purpose}</option>
            ))}
          </select>
        </label>
        <ul className="grid gap-1 text-sm">
          {selected.map((source, index) => (
            <li
              key={`${source.kind}-${"assetId" in source ? source.assetId : String(index)}`}
              className="flex items-center justify-between rounded-md bg-muted px-3 py-2"
            >
              <span>
                {source.kind} · {source.purpose}
              </span>
              <button
                type="button"
                className="cursor-pointer underline"
                onClick={() =>
                  setSelected((current) =>
                    current.filter((_, itemIndex) => itemIndex !== index),
                  )
                }
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      </section>

      <Form
        method="post"
        className="grid gap-4 rounded-lg border border-border p-5"
      >
        <input type="hidden" name="intent" value="start" />
        <input
          type="hidden"
          name="sources"
          value={JSON.stringify(submittedSources)}
        />
        <div className="grid gap-3 md:grid-cols-3">
          <Select name="productId" label="Product" rows={loaderData.products} />
          <Select
            name="audienceId"
            label="Audience"
            rows={loaderData.audiences}
          />
          <Select name="funnelId" label="Funnel" rows={loaderData.funnels} />
        </div>
        <label className="grid gap-1 text-sm">
          <span>Shared-kernel structured brief (JSON)</span>
          <textarea
            name="briefContext"
            className={clsx(inputClass, "min-h-80 font-mono")}
            required
            value={brief}
            onChange={(event) => setBrief(event.currentTarget.value)}
          />
        </label>
        <div className="flex flex-wrap gap-2">
          {GENERATION_DELIVERABLE_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              className="cursor-pointer rounded-md border border-border px-3 py-1.5 text-sm"
              onClick={() =>
                setBrief(JSON.stringify(briefExample(kind), null, 2))
              }
            >
              {WORKFLOW_DELIVERABLES[kind].label}
            </button>
          ))}
        </div>
        <button
          className="cursor-pointer rounded-md bg-foreground px-4 py-2 font-medium text-background"
          type="submit"
        >
          Start generation run
        </button>
      </Form>

      <section className="grid gap-3" aria-labelledby="recent-heading">
        <h2 id="recent-heading" className="text-xl font-semibold">
          Recent workflows
        </h2>
        <ul className="grid gap-2">
          {loaderData.recentWorkflows.map((row) => (
            <li key={row.id}>
              <Link
                className="flex justify-between rounded-md border border-border px-3 py-2 text-sm hover:bg-muted"
                to={`/generation/${row.id}`}
              >
                <span>{deliverableLabel(row.deliverableKind)}</span>
                <span>{row.status}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

function DeliverableWorkspaceLinks() {
  return (
    <nav
      aria-label="Supported generation workspaces"
      className="flex flex-wrap gap-2"
    >
      {Object.values(WORKFLOW_DELIVERABLES).map((deliverable) => (
        <Link
          key={deliverable.kind}
          className="cursor-pointer rounded-md border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted"
          to={deliverable.workspacePath}
        >
          {deliverable.label}
        </Link>
      ))}
    </nav>
  );
}

function deliverableLabel(value: string): string {
  const kind = parseGenerationDeliverableKind(value);
  return kind === undefined
    ? "Unknown deliverable"
    : WORKFLOW_DELIVERABLES[kind].label;
}

function SourceRow({
  name,
  disabled = false,
  onAdd,
}: {
  readonly name: string;
  readonly disabled?: boolean;
  readonly onAdd: (purpose: GenerationSourcePurpose) => void;
}) {
  const [purpose, setPurpose] = React.useState<GenerationSourcePurpose>(
    "benchmark_reference",
  );
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <select
        className={inputClass}
        value={purpose}
        onChange={(event) =>
          setPurpose(
            generationSourcePurposeSchema.parse(event.currentTarget.value),
          )
        }
      >
        {PURPOSES.map((one) => (
          <option key={one}>{one}</option>
        ))}
      </select>
      <button
        type="button"
        disabled={disabled}
        className="cursor-pointer underline disabled:cursor-not-allowed disabled:opacity-50"
        onClick={() => onAdd(purpose)}
      >
        Add
      </button>
    </div>
  );
}

function Select({
  name,
  label,
  rows,
}: {
  readonly name: string;
  readonly label: string;
  readonly rows: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}) {
  return (
    <label className="grid gap-1 text-sm">
      <span>{label}</span>
      <select className={inputClass} name={name} required>
        {rows.map((row) => (
          <option key={row.id} value={row.id}>
            {row.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function briefExample(
  kind: "advertorial" | "creator_brief" | "tof_ad" | "bof_ad",
): unknown {
  if (kind === "advertorial")
    return {
      deliverableKind: kind,
      angle: "A clear customer-relevant angle",
      supportingClaims: [],
      restrictions: [],
    };
  if (kind === "creator_brief")
    return {
      deliverableKind: kind,
      angle: "A clear creator angle",
      platform: "Instagram",
      targetDurationSeconds: 30,
      deliverableFormat: "Vertical video",
      deadlineAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      talkingPoints: ["Core product benefit"],
      requiredShots: [],
      requiredClaims: [],
      prohibitedClaims: [],
      callToAction: "Learn more",
    };
  return {
    deliverableKind: kind,
    outputMode: "copy_only",
    quantity: 1,
    placements: [{ name: "Meta feed", aspectRatio: "4:5" }],
    callToAction: "Shop now",
    requiredBadges: [],
    requiredClaims: [],
    prohibitedClaims: [],
  };
}
