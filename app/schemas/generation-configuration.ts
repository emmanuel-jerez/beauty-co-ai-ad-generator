import { z } from "zod";

import {
  audienceIdSchema,
  brandRuleIdSchema,
  claimRuleIdSchema,
  claimRuleKindSchema,
  configVersionLabelSchema,
  funnelIdSchema,
  generationPolicyConfigSchema,
  generationPolicyIdSchema,
  governedNameSchema,
  governedTextSchema,
  modelRouteIdSchema,
  modelRouteKeySchema,
  modelRouteParametersSchema,
  modelRouteVersionIdSchema,
  productIdSchema,
  promptTemplateIdSchema,
  promptVersionIdSchema,
} from "./generation-config";
import { generationDeliverableKindSchema } from "./generation";

const optionalGovernedText = z
  .union([governedTextSchema, z.literal("")])
  .transform((value) => (value === "" ? null : value));

/** Every admin mutation the Phase 3 configuration surface accepts. */
export const generationConfigurationCommandSchema = z.discriminatedUnion(
  "kind",
  [
    z.object({
      kind: z.literal("create_product"),
      name: governedNameSchema,
      description: optionalGovernedText,
    }),
    z.object({
      kind: z.literal("create_audience"),
      name: governedNameSchema,
      description: optionalGovernedText,
    }),
    z.object({
      kind: z.literal("create_funnel"),
      name: governedNameSchema,
      destination: governedNameSchema,
      description: optionalGovernedText,
    }),
    z.object({
      kind: z.literal("create_brand_rule"),
      title: governedNameSchema,
      ruleText: governedTextSchema,
    }),
    z.object({
      kind: z.literal("create_claim_rule"),
      productId: z.union([productIdSchema, z.null()]),
      ruleKind: claimRuleKindSchema,
      claimText: governedTextSchema,
    }),
    z.object({
      kind: z.literal("create_prompt_template"),
      deliverableKind: generationDeliverableKindSchema,
      name: governedNameSchema,
    }),
    z.object({
      kind: z.literal("create_prompt_version"),
      promptTemplateId: promptTemplateIdSchema,
      versionLabel: configVersionLabelSchema,
      content: governedTextSchema,
    }),
    z.object({
      kind: z.literal("activate_prompt_version"),
      id: promptVersionIdSchema,
    }),
    z.object({
      kind: z.literal("create_model_route"),
      routeKey: modelRouteKeySchema,
      description: optionalGovernedText,
    }),
    z.object({
      kind: z.literal("create_model_route_version"),
      modelRouteId: modelRouteIdSchema,
      versionLabel: configVersionLabelSchema,
      model: governedNameSchema,
      parameters: modelRouteParametersSchema,
    }),
    z.object({
      kind: z.literal("activate_model_route_version"),
      id: modelRouteVersionIdSchema,
    }),
    z.object({
      kind: z.literal("create_generation_policy"),
      versionLabel: configVersionLabelSchema,
      config: generationPolicyConfigSchema,
    }),
    z.object({
      kind: z.literal("activate_generation_policy"),
      id: generationPolicyIdSchema,
    }),
    z.object({
      kind: z.literal("create_exact_copy_cohort"),
      canonicalizerVersion: configVersionLabelSchema,
      hashAlgorithmVersion: configVersionLabelSchema,
      keyVersion: configVersionLabelSchema,
    }),
    z.object({ kind: z.literal("retire_product"), id: productIdSchema }),
    z.object({ kind: z.literal("retire_audience"), id: audienceIdSchema }),
    z.object({ kind: z.literal("retire_funnel"), id: funnelIdSchema }),
    z.object({ kind: z.literal("retire_brand_rule"), id: brandRuleIdSchema }),
    z.object({ kind: z.literal("retire_claim_rule"), id: claimRuleIdSchema }),
  ],
);

export type GenerationConfigurationCommand = z.infer<
  typeof generationConfigurationCommandSchema
>;
