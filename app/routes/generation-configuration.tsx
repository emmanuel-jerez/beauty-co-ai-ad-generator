import { Form, data } from "react-router";
import type { UNSAFE_DataWithResponseInit as DataWithResponseInit } from "react-router";
import clsx from "clsx";
import { ZodError } from "zod";

import type { Route } from "./+types/generation-configuration";
import { requireAccessAuth } from "~/lib/auth/access-scopes.server";
import { getDatabase } from "~/lib/db/client.server";
import {
  applyGenerationConfigurationCommand,
  loadGenerationConfiguration,
  type GenerationConfigurationSnapshot,
} from "~/lib/generation/configuration.server";
import { privateNoStoreHeaders } from "~/lib/routing/server-timing.server";

export function meta(): Array<{ title: string }> {
  return [{ title: "Generation configuration · Beauty Co. Creative Workspace" }];
}

export function headers({
  loaderHeaders,
}: Route.HeadersArgs): Record<string, string> {
  return privateNoStoreHeaders(loaderHeaders);
}

export function loader({
  context,
}: Route.LoaderArgs): Promise<GenerationConfigurationSnapshot> {
  return loadGenerationConfiguration(getDatabase(), requireAccessAuth(context));
}

type ConfigurationActionData =
  | {
      readonly success: true;
      readonly result: { readonly id: string; readonly action: string };
    }
  | { readonly success: false; readonly error: string };

export async function action({
  request,
  context,
}: Route.ActionArgs): Promise<DataWithResponseInit<ConfigurationActionData>> {
  const auth = requireAccessAuth(context);
  const form = await request.formData();
  try {
    const result = await applyGenerationConfigurationCommand(
      getDatabase(),
      auth,
      generationConfigurationCommandFromForm(form),
    );
    return data(
      { success: true as const, result },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error: unknown) {
    if (error instanceof Response) throw error;
    const status = configurationActionErrorStatus(error);
    if (status === null) throw error;
    return data(
      {
        success: false as const,
        error:
          status === 409
            ? "That configuration identity is already in use. Choose a new unique name or version label."
            : "The configuration change was not accepted. Check every field and try again.",
      },
      {
        status,
        headers: { "Cache-Control": "private, no-store" },
      },
    );
  }
}

class ConfigurationFormError extends Error {}

export function configurationActionErrorStatus(
  error: unknown,
): 400 | 409 | null {
  if (error instanceof ConfigurationFormError || error instanceof ZodError) {
    return 400;
  }
  return errorChainHasCode(error, "23505") ? 409 : null;
}

function errorChainHasCode(error: unknown, expectedCode: string): boolean {
  const seen = new Set<unknown>();
  let current = error;
  while (
    typeof current === "object" &&
    current !== null &&
    !seen.has(current)
  ) {
    seen.add(current);
    if (
      "code" in current &&
      typeof current.code === "string" &&
      current.code === expectedCode
    ) {
      return true;
    }
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}

export function generationConfigurationCommandFromForm(
  form: FormData,
): Record<string, unknown> {
  const kind = required(form, "kind");
  switch (kind) {
    case "create_product":
    case "create_audience":
      return {
        kind,
        name: required(form, "name"),
        description: text(form, "description"),
      };
    case "create_funnel":
      return {
        kind,
        name: required(form, "name"),
        destination: required(form, "destination"),
        description: text(form, "description"),
      };
    case "create_brand_rule":
      return {
        kind,
        title: required(form, "title"),
        ruleText: required(form, "ruleText"),
      };
    case "create_claim_rule":
      return {
        kind,
        productId: text(form, "productId") || null,
        ruleKind: required(form, "ruleKind"),
        claimText: required(form, "claimText"),
      };
    case "create_prompt_template":
      return {
        kind,
        deliverableKind: required(form, "deliverableKind"),
        name: required(form, "name"),
      };
    case "create_prompt_version":
      return {
        kind,
        promptTemplateId: required(form, "promptTemplateId"),
        versionLabel: required(form, "versionLabel"),
        content: required(form, "content"),
      };
    case "create_model_route":
      return {
        kind,
        routeKey: required(form, "routeKey"),
        description: text(form, "description"),
      };
    case "create_model_route_version":
      return {
        kind,
        modelRouteId: required(form, "modelRouteId"),
        versionLabel: required(form, "versionLabel"),
        model: required(form, "model"),
        parameters: json(form, "parameters"),
      };
    case "create_generation_policy":
      return {
        kind,
        versionLabel: required(form, "versionLabel"),
        config: json(form, "config"),
      };
    case "create_exact_copy_cohort":
      return {
        kind,
        canonicalizerVersion: required(form, "canonicalizerVersion"),
        hashAlgorithmVersion: required(form, "hashAlgorithmVersion"),
        keyVersion: required(form, "keyVersion"),
      };
    case "activate_prompt_version":
    case "activate_model_route_version":
    case "activate_generation_policy":
    case "retire_product":
    case "retire_audience":
    case "retire_funnel":
    case "retire_brand_rule":
    case "retire_claim_rule":
      return { kind, id: required(form, "id") };
    default:
      return { kind };
  }
}

function text(form: FormData, key: string): string {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function required(form: FormData, key: string): string {
  const value = text(form, key);
  if (value === "") throw new ConfigurationFormError(`${key} is required`);
  return value;
}

function json(form: FormData, key: string): unknown {
  try {
    return JSON.parse(required(form, key));
  } catch (error: unknown) {
    if (error instanceof ConfigurationFormError) throw error;
    throw new ConfigurationFormError(`${key} must be valid JSON`);
  }
}

const inputClass =
  "min-w-0 rounded-md border border-border bg-background px-3 py-2 text-sm";
const buttonClass =
  "cursor-pointer rounded-md bg-foreground px-3 py-2 text-sm font-medium text-background hover:opacity-90";

function ConfigForm({
  kind,
  children,
  label,
}: {
  readonly kind: string;
  readonly children: React.ReactNode;
  readonly label: string;
}) {
  return (
    <Form
      method="post"
      className="grid gap-3 rounded-lg border border-border p-4"
    >
      <input type="hidden" name="kind" value={kind} />
      {children}
      <button type="submit" className={buttonClass}>
        {label}
      </button>
    </Form>
  );
}

function TextInput({
  name,
  label,
  required: isRequired = true,
}: {
  readonly name: string;
  readonly label: string;
  readonly required?: boolean;
}) {
  return (
    <label className="grid gap-1 text-sm">
      <span>{label}</span>
      <input className={inputClass} name={name} required={isRequired} />
    </label>
  );
}

function JsonInput({
  name,
  label,
  placeholder,
  initialValue,
}: {
  readonly name: string;
  readonly label: string;
  readonly placeholder?: string;
  readonly initialValue?: string;
}) {
  return (
    <label className="grid gap-1 text-sm">
      <span>{label}</span>
      <textarea
        className={clsx(inputClass, "min-h-32 font-mono")}
        name={name}
        required
        placeholder={placeholder}
        defaultValue={initialValue}
      />
    </label>
  );
}

export default function GenerationConfiguration({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const activeProducts = loaderData.products.filter(
    (row) => row.status === "active",
  );
  const productNames = new Map(
    loaderData.products.map((row) => [row.id, row.name]),
  );
  const promptOwners = new Map(
    loaderData.promptTemplates.map((row) => [
      row.id,
      `${row.deliverableKind} · ${row.name}`,
    ]),
  );
  const modelRouteOwners = new Map(
    loaderData.modelRoutes.map((row) => [row.id, row.routeKey]),
  );
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-10 px-6 py-12">
      <header className="grid gap-2">
        <h1 className="text-3xl font-semibold tracking-tight">
          Generation configuration
        </h1>
        <p className="text-muted-foreground">
          Provision governed context, prompts, provider routes, policy, and
          exact-copy cohorts. Versions are immutable; activation retires the
          prior active version atomically.
        </p>
        {actionData ? (
          <p role="status" className="text-sm">
            {actionData.success ? "Configuration saved." : actionData.error}
          </p>
        ) : null}
      </header>

      <section className="grid gap-4" aria-labelledby="context-heading">
        <h2 id="context-heading" className="text-xl font-semibold">
          Campaign context
        </h2>
        <div className="grid gap-4 md:grid-cols-3">
          <ConfigForm kind="create_product" label="Create product">
            <TextInput name="name" label="Product name" />
            <TextInput
              name="description"
              label="Description"
              required={false}
            />
          </ConfigForm>
          <ConfigForm kind="create_audience" label="Create audience">
            <TextInput name="name" label="Audience name" />
            <TextInput
              name="description"
              label="Description"
              required={false}
            />
          </ConfigForm>
          <ConfigForm kind="create_funnel" label="Create funnel">
            <TextInput name="name" label="Funnel name" />
            <TextInput name="destination" label="Destination" />
            <TextInput
              name="description"
              label="Description"
              required={false}
            />
          </ConfigForm>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          <GovernedRecordList
            heading="Products"
            rows={loaderData.products}
            label={(row) => row.name}
            detail={(row) => row.description ?? "No description"}
            retirementKind="retire_product"
          />
          <GovernedRecordList
            heading="Audiences"
            rows={loaderData.audiences}
            label={(row) => row.name}
            detail={(row) => row.description ?? "No description"}
            retirementKind="retire_audience"
          />
          <GovernedRecordList
            heading="Funnels"
            rows={loaderData.funnels}
            label={(row) => row.name}
            detail={(row) =>
              `${row.destination}${row.description ? ` · ${row.description}` : ""}`
            }
            retirementKind="retire_funnel"
          />
        </div>
      </section>

      <section className="grid gap-4" aria-labelledby="rules-heading">
        <h2 id="rules-heading" className="text-xl font-semibold">
          Brand and claims authority
        </h2>
        <div className="grid gap-4 md:grid-cols-2">
          <ConfigForm kind="create_brand_rule" label="Create brand rule">
            <TextInput name="title" label="Title" />
            <JsonInput
              name="ruleText"
              label="Rule text"
              placeholder="Describe the authoritative brand rule."
            />
          </ConfigForm>
          <ConfigForm kind="create_claim_rule" label="Create claim rule">
            <label className="grid gap-1 text-sm">
              <span>Product (blank means global)</span>
              <select name="productId" className={inputClass}>
                <option value="">Global</option>
                {activeProducts.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-sm">
              <span>Rule kind</span>
              <select name="ruleKind" className={inputClass}>
                <option value="required">Required</option>
                <option value="prohibited">Prohibited</option>
              </select>
            </label>
            <JsonInput
              name="claimText"
              label="Claim rule"
              placeholder="Describe required evidence or prohibited language."
            />
          </ConfigForm>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <GovernedRecordList
            heading="Brand rules"
            rows={loaderData.brandRules}
            label={(row) => row.title}
            detail={(row) => row.ruleText}
            retirementKind="retire_brand_rule"
          />
          <GovernedRecordList
            heading="Claim rules"
            rows={loaderData.claimRules}
            label={(row) =>
              `${row.kind} · ${
                row.productId === null
                  ? "Global"
                  : (productNames.get(row.productId) ?? row.productId)
              }`
            }
            detail={(row) => row.claimText}
            retirementKind="retire_claim_rule"
          />
        </div>
      </section>

      <section className="grid gap-4" aria-labelledby="prompts-heading">
        <h2 id="prompts-heading" className="text-xl font-semibold">
          Prompt templates
        </h2>
        <div className="grid gap-4 md:grid-cols-2">
          <ConfigForm kind="create_prompt_template" label="Create template">
            <label className="grid gap-1 text-sm">
              <span>Deliverable</span>
              <select name="deliverableKind" className={inputClass}>
                {["advertorial", "creator_brief", "tof_ad", "bof_ad"].map(
                  (kind) => (
                    <option key={kind}>{kind}</option>
                  ),
                )}
              </select>
            </label>
            <TextInput name="name" label="Template name" />
          </ConfigForm>
          <ConfigForm kind="create_prompt_version" label="Create draft version">
            <label className="grid gap-1 text-sm">
              <span>Template</span>
              <select name="promptTemplateId" required className={inputClass}>
                {loaderData.promptTemplates
                  .filter((row) => row.status === "active")
                  .map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.deliverableKind} · {row.name}
                    </option>
                  ))}
              </select>
            </label>
            <TextInput name="versionLabel" label="Version label" />
            <JsonInput
              name="content"
              label="Prompt instructions"
              placeholder="Write provider instructions. Untrusted source content is supplied separately."
            />
          </ConfigForm>
        </div>
        <GovernedRecordList
          heading="Templates"
          rows={loaderData.promptTemplates}
          label={(row) => `${row.deliverableKind} · ${row.name}`}
        />
        <VersionList
          rows={loaderData.promptVersions}
          activationKind="activate_prompt_version"
          ownerLabel={(row) =>
            promptOwners.get(row.promptTemplateId) ?? row.promptTemplateId
          }
        />
      </section>

      <section className="grid gap-4" aria-labelledby="routes-heading">
        <h2 id="routes-heading" className="text-xl font-semibold">
          Model routes
        </h2>
        <div className="grid gap-4 md:grid-cols-2">
          <ConfigForm kind="create_model_route" label="Create route">
            <TextInput name="routeKey" label="Route key" />
            <TextInput
              name="description"
              label="Description"
              required={false}
            />
          </ConfigForm>
          <ConfigForm
            kind="create_model_route_version"
            label="Create draft version"
          >
            <label className="grid gap-1 text-sm">
              <span>Route</span>
              <select name="modelRouteId" required className={inputClass}>
                {loaderData.modelRoutes
                  .filter((row) => row.status === "active")
                  .map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.routeKey}
                    </option>
                  ))}
              </select>
            </label>
            <TextInput name="versionLabel" label="Version label" />
            <TextInput name="model" label="Provider model" />
            <JsonInput
              name="parameters"
              label="Route parameters (JSON)"
              initialValue="{}"
            />
          </ConfigForm>
        </div>
        <GovernedRecordList
          heading="Routes"
          rows={loaderData.modelRoutes}
          label={(row) => row.routeKey}
          detail={(row) => row.description ?? "No description"}
        />
        <VersionList
          rows={loaderData.modelRouteVersions}
          activationKind="activate_model_route_version"
          ownerLabel={(row) =>
            modelRouteOwners.get(row.modelRouteId) ?? row.modelRouteId
          }
        />
      </section>

      <section className="grid gap-4" aria-labelledby="policy-heading">
        <h2 id="policy-heading" className="text-xl font-semibold">
          Generation policy and exact-copy cohort
        </h2>
        <div className="grid gap-4 md:grid-cols-2">
          <ConfigForm
            kind="create_generation_policy"
            label="Create draft policy"
          >
            <TextInput name="versionLabel" label="Version label" />
            <JsonInput
              name="config"
              label="Validated policy JSON"
              initialValue={POLICY_EXAMPLE}
            />
          </ConfigForm>
          <ConfigForm
            kind="create_exact_copy_cohort"
            label="Rotate to new cohort"
          >
            <TextInput
              name="canonicalizerVersion"
              label="Canonicalizer version"
            />
            <TextInput
              name="hashAlgorithmVersion"
              label="Hash algorithm version"
            />
            <TextInput name="keyVersion" label="Secret key version" />
          </ConfigForm>
        </div>
        <VersionList
          rows={loaderData.policies}
          activationKind="activate_generation_policy"
          ownerLabel={() => "Workspace-wide policy"}
        />
        <GovernedRecordList
          heading="Exact-copy cohorts"
          rows={loaderData.exactCopyCohorts}
          label={(row) =>
            `${row.canonicalizerVersion} canonicalizer · ${row.hashAlgorithmVersion} hash`
          }
          detail={(row) => `Secret key version ${row.keyVersion}`}
        />
      </section>
    </main>
  );
}

function GovernedRecordList<
  Row extends { readonly id: string; readonly status: string },
>({
  rows,
  heading,
  label,
  detail,
  retirementKind,
}: {
  readonly rows: ReadonlyArray<Row>;
  readonly heading: string;
  readonly label: (row: Row) => string;
  readonly detail?: (row: Row) => string;
  readonly retirementKind?: string;
}) {
  return (
    <section className="grid content-start gap-2" aria-label={heading}>
      <h3 className="font-medium">{heading}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No records provisioned.</p>
      ) : (
        <ul className="grid gap-2">
          {rows.map((row) => {
            const recordLabel = label(row);
            return (
              <li
                key={row.id}
                className="grid gap-2 rounded-md border border-border px-3 py-2 text-sm"
              >
                <div className="grid min-w-0 gap-1">
                  <span className="font-medium">{recordLabel}</span>
                  {detail ? (
                    <span className="text-muted-foreground">{detail(row)}</span>
                  ) : null}
                  <span className="text-xs text-muted-foreground">
                    {row.status} · <code className="break-all">{row.id}</code>
                  </span>
                </div>
                {retirementKind && row.status === "active" ? (
                  <Form method="post">
                    <input type="hidden" name="kind" value={retirementKind} />
                    <input type="hidden" name="id" value={row.id} />
                    <button
                      className="cursor-pointer underline"
                      type="submit"
                      aria-label={`Retire ${recordLabel}`}
                    >
                      Retire
                    </button>
                  </Form>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function VersionList<
  Row extends {
    readonly id: string;
    readonly versionLabel: string;
    readonly status: string;
  },
>({
  rows,
  activationKind,
  ownerLabel,
}: {
  readonly rows: ReadonlyArray<Row>;
  readonly activationKind: string;
  readonly ownerLabel?: (row: Row) => string;
}) {
  if (rows.length === 0)
    return (
      <p className="text-sm text-muted-foreground">No versions provisioned.</p>
    );
  return (
    <ul className="grid gap-2">
      {rows.map((row) => (
        <li
          key={row.id}
          className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-sm"
        >
          <span className="grid min-w-0 gap-1">
            {ownerLabel ? (
              <span className="font-medium">{ownerLabel(row)}</span>
            ) : null}
            <span>
              {row.versionLabel} · {row.status}
            </span>
            <code className="break-all text-xs text-muted-foreground">
              {row.id}
            </code>
          </span>
          {row.status === "draft" ? (
            <Form method="post">
              <input type="hidden" name="kind" value={activationKind} />
              <input type="hidden" name="id" value={row.id} />
              <button className="cursor-pointer underline" type="submit">
                Activate
              </button>
            </Form>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

const POLICY_EXAMPLE = JSON.stringify(
  {
    attemptBudget: 3,
    novelty: {
      embeddingSpace: {
        model: "set-to-active-embedding-route-model",
        dimensions: 1536,
        distanceFunction: "cosine",
        fingerprintSchemaVersion: "v1",
      },
      semanticDistanceThreshold: 0.15,
      comparisonFeatures: ["angle", "hook"],
    },
    quality: { minimumQualityScore: 0.75 },
    retention: {
      outputRetentionDays: 30,
      fingerprintRetentionDays: 90,
      exactCopyProtectionDays: 365,
    },
    budgets: { perUserConcurrentWorkflows: 2, perUserDailyWorkflows: 25 },
    quantity: { maximumItemsPerRequest: 10 },
  },
  null,
  2,
);
