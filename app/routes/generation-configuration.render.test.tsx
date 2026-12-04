// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, it } from "vitest";

import {
  audienceIdSchema,
  brandRuleIdSchema,
  claimRuleIdSchema,
  configVersionLabelSchema,
  funnelIdSchema,
  generationPolicyConfigSchema,
  generationPolicyIdSchema,
  modelRouteIdSchema,
  modelRouteKeySchema,
  modelRouteVersionIdSchema,
  productIdSchema,
  promptTemplateIdSchema,
  promptVersionIdSchema,
} from "~/schemas/generation-config";
import { exactCopyCohortIdSchema } from "~/schemas/novelty";

import type { Route } from "./+types/generation-configuration";
import GenerationConfiguration, {
  configurationActionErrorStatus,
  generationConfigurationCommandFromForm,
  headers,
} from "./generation-configuration";

afterEach(() => cleanup());

const loaderData: Route.ComponentProps["loaderData"] = {
  products: [],
  audiences: [],
  funnels: [],
  brandRules: [],
  claimRules: [],
  promptTemplates: [],
  promptVersions: [],
  modelRoutes: [],
  modelRouteVersions: [],
  policies: [],
  exactCopyCohorts: [],
};

const PRODUCT_ID = productIdSchema.parse(
  "00000000-0000-4000-8000-000000000001",
);
const AUDIENCE_ID = audienceIdSchema.parse(
  "00000000-0000-4000-8000-000000000002",
);
const FUNNEL_ID = funnelIdSchema.parse("00000000-0000-4000-8000-000000000003");
const BRAND_RULE_ID = brandRuleIdSchema.parse(
  "00000000-0000-4000-8000-000000000004",
);
const CLAIM_RULE_ID = claimRuleIdSchema.parse(
  "00000000-0000-4000-8000-000000000005",
);
const TEMPLATE_ID = promptTemplateIdSchema.parse(
  "00000000-0000-4000-8000-000000000006",
);
const PROMPT_VERSION_ID = promptVersionIdSchema.parse(
  "00000000-0000-4000-8000-000000000007",
);
const MODEL_ROUTE_ID = modelRouteIdSchema.parse(
  "00000000-0000-4000-8000-000000000008",
);
const MODEL_ROUTE_VERSION_ID = modelRouteVersionIdSchema.parse(
  "00000000-0000-4000-8000-000000000009",
);
const POLICY_ID = generationPolicyIdSchema.parse(
  "00000000-0000-4000-8000-000000000010",
);
const COHORT_ID = exactCopyCohortIdSchema.parse(
  "00000000-0000-4000-8000-000000000011",
);
const CREATED_BY_USER_ID = "00000000-0000-4000-8000-0000000000ff";
const CREATED_AT = new Date("2026-09-01T12:00:00.000Z");
const RETIRED_AT = new Date("2026-09-01T13:00:00.000Z");

const populatedLoaderData = {
  products: [
    {
      id: PRODUCT_ID,
      name: "Neck Cream",
      description: "Core product",
      status: "active",
      retiredAt: null,
      createdByUserId: CREATED_BY_USER_ID,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
  ],
  audiences: [
    {
      id: AUDIENCE_ID,
      name: "Women 40+",
      description: null,
      status: "retired",
      retiredAt: RETIRED_AT,
      createdByUserId: CREATED_BY_USER_ID,
      createdAt: CREATED_AT,
      updatedAt: RETIRED_AT,
    },
  ],
  funnels: [
    {
      id: FUNNEL_ID,
      name: "Store",
      destination: "Shopify",
      description: null,
      status: "active",
      retiredAt: null,
      createdByUserId: CREATED_BY_USER_ID,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
  ],
  brandRules: [
    {
      id: BRAND_RULE_ID,
      title: "Voice",
      ruleText: "Be precise and warm.",
      status: "active",
      retiredAt: null,
      createdByUserId: CREATED_BY_USER_ID,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
  ],
  claimRules: [
    {
      id: CLAIM_RULE_ID,
      productId: PRODUCT_ID,
      kind: "required",
      claimText: "Use approved substantiation.",
      status: "active",
      retiredAt: null,
      createdByUserId: CREATED_BY_USER_ID,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
  ],
  promptTemplates: [
    {
      id: TEMPLATE_ID,
      deliverableKind: "advertorial",
      name: "Default prompt",
      status: "active",
      retiredAt: null,
      createdByUserId: CREATED_BY_USER_ID,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
  ],
  promptVersions: [
    {
      id: PROMPT_VERSION_ID,
      promptTemplateId: TEMPLATE_ID,
      versionLabel: configVersionLabelSchema.parse("v2"),
      content: "Prompt text",
      status: "draft",
      retiredAt: null,
      createdByUserId: CREATED_BY_USER_ID,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
  ],
  modelRoutes: [
    {
      id: MODEL_ROUTE_ID,
      routeKey: modelRouteKeySchema.parse("text_default"),
      description: "Primary text lane",
      status: "active",
      retiredAt: null,
      createdByUserId: CREATED_BY_USER_ID,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
  ],
  modelRouteVersions: [
    {
      id: MODEL_ROUTE_VERSION_ID,
      modelRouteId: MODEL_ROUTE_ID,
      versionLabel: configVersionLabelSchema.parse("v3"),
      model: "test-model",
      parameters: {},
      status: "active",
      retiredAt: null,
      createdByUserId: CREATED_BY_USER_ID,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
  ],
  policies: [
    {
      id: POLICY_ID,
      versionLabel: configVersionLabelSchema.parse("v4"),
      config: generationPolicyConfigSchema.parse({
        attemptBudget: 3,
        novelty: {
          embeddingSpace: {
            model: "test-embedding-model",
            dimensions: 8,
            distanceFunction: "cosine",
            fingerprintSchemaVersion: "v1",
          },
          semanticDistanceThreshold: 0.15,
          comparisonFeatures: [],
        },
        quality: { minimumQualityScore: 0.75 },
        retention: {
          outputRetentionDays: 30,
          fingerprintRetentionDays: 90,
          exactCopyProtectionDays: 365,
        },
        budgets: {
          perUserConcurrentWorkflows: 2,
          perUserDailyWorkflows: 25,
        },
        quantity: { maximumItemsPerRequest: 10 },
      }),
      status: "draft",
      retiredAt: null,
      createdByUserId: CREATED_BY_USER_ID,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
  ],
  exactCopyCohorts: [
    {
      id: COHORT_ID,
      canonicalizerVersion: configVersionLabelSchema.parse("v1"),
      hashAlgorithmVersion: configVersionLabelSchema.parse("v1"),
      keyVersion: configVersionLabelSchema.parse("key-v2"),
      status: "current",
      retiredAt: null,
      createdByUserId: CREATED_BY_USER_ID,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
  ],
} satisfies Route.ComponentProps["loaderData"];

function props(
  actionData: Route.ComponentProps["actionData"] = {
    success: true,
    result: { id: "test-id", action: "test.action" },
  },
  data: Route.ComponentProps["loaderData"] = loaderData,
): Route.ComponentProps {
  return {
    loaderData: data,
    actionData,
    params: {},
    matches: [
      {
        id: "root",
        params: {},
        pathname: "/",
        data: undefined,
        loaderData: undefined,
        handle: undefined,
      },
      {
        id: "routes/protected",
        params: {},
        pathname: "/generation/configuration",
        data: undefined,
        loaderData: undefined,
        handle: undefined,
      },
      {
        id: "routes/generation-configuration",
        params: {},
        pathname: "/generation/configuration",
        data,
        loaderData: data,
        handle: undefined,
      },
    ],
  };
}

function renderConfiguration(
  actionData: Route.ComponentProps["actionData"] = {
    success: true,
    result: { id: "test-id", action: "test.action" },
  },
  data: Route.ComponentProps["loaderData"] = loaderData,
): ReturnType<typeof render> {
  const Stub = createRoutesStub([
    {
      path: "/generation/configuration",
      Component: (): React.ReactElement => (
        <GenerationConfiguration {...props(actionData, data)} />
      ),
    },
  ]);
  return render(<Stub initialEntries={["/generation/configuration"]} />);
}

function textarea(label: string): HTMLTextAreaElement {
  const element = screen.getByLabelText(label);
  if (!(element instanceof HTMLTextAreaElement)) {
    throw new Error(`${label} is not a textarea`);
  }
  return element;
}

describe("generation configuration workspace", () => {
  it("renders every governed configuration family and its empty version states", () => {
    renderConfiguration();

    expect(
      screen.getByRole("heading", { name: "Generation configuration" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "Campaign context" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "Brand and claims authority" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "Prompt templates" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "Model routes" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("heading", {
        name: "Generation policy and exact-copy cohort",
      }),
    ).not.toBeNull();
    expect(screen.getAllByText("No versions provisioned.")).toHaveLength(3);
    expect(
      screen.getByRole("region", { name: "Exact-copy cohorts" }),
    ).not.toBeNull();
  });

  it("shows authored action feedback", () => {
    renderConfiguration({
      success: false,
      error: "The change was not accepted.",
    });

    expect(screen.getByRole("status").textContent).toBe(
      "The change was not accepted.",
    );
  });

  it("renders identifiable records, owners, statuses, and supported lifecycle controls", () => {
    renderConfiguration(
      { success: true, result: { id: "test-id", action: "test.action" } },
      populatedLoaderData,
    );

    expect(screen.getByText("Core product")).not.toBeNull();
    expect(screen.getByText("required · Neck Cream")).not.toBeNull();
    expect(screen.getByText("Be precise and warm.")).not.toBeNull();
    expect(screen.getAllByText("advertorial · Default prompt")).toHaveLength(3);
    expect(screen.getAllByText("text_default")).toHaveLength(3);
    expect(screen.getByText("Workspace-wide policy")).not.toBeNull();
    expect(screen.getByText("v1 canonicalizer · v1 hash")).not.toBeNull();
    expect(screen.getByText("Secret key version key-v2")).not.toBeNull();
    expect(screen.getByText(PRODUCT_ID)).not.toBeNull();

    expect(
      screen.getByRole("button", { name: "Retire Neck Cream" }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Retire Women 40+" }),
    ).toBeNull();
    expect(screen.getAllByRole("button", { name: "Activate" })).toHaveLength(2);
  });

  it("keeps instructional examples out of submitted textarea values", () => {
    renderConfiguration();

    const brandRule = textarea("Rule text");
    const prompt = textarea("Prompt instructions");
    const parameters = textarea("Route parameters (JSON)");
    const policy = textarea("Validated policy JSON");

    expect(brandRule.value).toBe("");
    expect(brandRule.placeholder).toContain("authoritative brand rule");
    expect(prompt.value).toBe("");
    expect(prompt.placeholder).toContain("provider instructions");
    expect(parameters.value).toBe("{}");
    expect(policy.value).toContain('"attemptBudget": 3');
  });

  it("never permits shared caching", () => {
    expect(
      headers({
        loaderHeaders: new Headers(),
        parentHeaders: new Headers(),
        actionHeaders: new Headers(),
        errorHeaders: undefined,
      })["Cache-Control"],
    ).toBe("private, no-store");
  });

  it.each([
    [
      {
        kind: "create_product",
        name: "Neck Cream",
        description: "  Core product  ",
      },
      {
        kind: "create_product",
        name: "Neck Cream",
        description: "Core product",
      },
    ],
    [
      { kind: "create_audience", name: "Women 40+", description: "" },
      { kind: "create_audience", name: "Women 40+", description: "" },
    ],
    [
      {
        kind: "create_funnel",
        name: "Shop",
        destination: "Store",
        description: "Direct",
      },
      {
        kind: "create_funnel",
        name: "Shop",
        destination: "Store",
        description: "Direct",
      },
    ],
    [
      { kind: "create_brand_rule", title: "Voice", ruleText: "Be clear." },
      { kind: "create_brand_rule", title: "Voice", ruleText: "Be clear." },
    ],
    [
      {
        kind: "create_claim_rule",
        productId: "",
        ruleKind: "prohibited",
        claimText: "No cures.",
      },
      {
        kind: "create_claim_rule",
        productId: null,
        ruleKind: "prohibited",
        claimText: "No cures.",
      },
    ],
    [
      {
        kind: "create_prompt_template",
        deliverableKind: "advertorial",
        name: "Default",
      },
      {
        kind: "create_prompt_template",
        deliverableKind: "advertorial",
        name: "Default",
      },
    ],
    [
      {
        kind: "create_prompt_version",
        promptTemplateId: "template-id",
        versionLabel: "v1",
        content: "Prompt",
      },
      {
        kind: "create_prompt_version",
        promptTemplateId: "template-id",
        versionLabel: "v1",
        content: "Prompt",
      },
    ],
    [
      { kind: "create_model_route", routeKey: "text_default", description: "" },
      { kind: "create_model_route", routeKey: "text_default", description: "" },
    ],
    [
      {
        kind: "create_model_route_version",
        modelRouteId: "route-id",
        versionLabel: "v1",
        model: "model",
        parameters: '{"temperature":0.2}',
      },
      {
        kind: "create_model_route_version",
        modelRouteId: "route-id",
        versionLabel: "v1",
        model: "model",
        parameters: { temperature: 0.2 },
      },
    ],
    [
      {
        kind: "create_generation_policy",
        versionLabel: "v1",
        config: '{"attemptBudget":3}',
      },
      {
        kind: "create_generation_policy",
        versionLabel: "v1",
        config: { attemptBudget: 3 },
      },
    ],
    [
      {
        kind: "create_exact_copy_cohort",
        canonicalizerVersion: "v1",
        hashAlgorithmVersion: "v1",
        keyVersion: "v2",
      },
      {
        kind: "create_exact_copy_cohort",
        canonicalizerVersion: "v1",
        hashAlgorithmVersion: "v1",
        keyVersion: "v2",
      },
    ],
    [
      { kind: "activate_prompt_version", id: "version-id" },
      { kind: "activate_prompt_version", id: "version-id" },
    ],
    [
      { kind: "retire_product", id: "product-id" },
      { kind: "retire_product", id: "product-id" },
    ],
    [{ kind: "unknown_command" }, { kind: "unknown_command" }],
  ])("parses governed form command %#", (values, expected) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(values)) form.set(key, value);

    expect(generationConfigurationCommandFromForm(form)).toEqual(expected);
  });

  it("rejects missing required fields and invalid JSON before database work", () => {
    const missing = new FormData();
    missing.set("kind", "create_product");
    expect(() => generationConfigurationCommandFromForm(missing)).toThrow(
      /name is required/u,
    );

    const invalidJson = new FormData();
    invalidJson.set("kind", "create_generation_policy");
    invalidJson.set("versionLabel", "v1");
    invalidJson.set("config", "{");
    let invalidJsonError: unknown;
    try {
      generationConfigurationCommandFromForm(invalidJson);
    } catch (error: unknown) {
      invalidJsonError = error;
    }
    expect(configurationActionErrorStatus(invalidJsonError)).toBe(400);
    expect(configurationActionErrorStatus(new Error("database offline"))).toBe(
      null,
    );
    expect(configurationActionErrorStatus({ cause: { code: "23505" } })).toBe(
      409,
    );
  });
});
