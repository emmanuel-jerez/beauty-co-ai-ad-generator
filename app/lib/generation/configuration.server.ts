import { and, asc, eq, exists, gt, ne, sql } from "drizzle-orm";

import { recordAuditEvent } from "~/lib/audit/audit.server";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import { hasAccessScope } from "~/lib/auth/access-scopes";
import { getExactCopyKeyResolver } from "~/lib/generation/generation-env.server";
import { generationRuleAuthorityBudgetViolation } from "~/lib/generation/authority-budget";
import { DEFAULT_EXACT_COPY_IMPLEMENTATIONS } from "~/lib/novelty/exact-copy.server";
import type { ExactCopyKeyResolver } from "~/lib/novelty/novelty.types";
import type { Database, DatabaseTransaction } from "~/lib/db/client.server";
import {
  audiences,
  brandRules,
  claimRules,
  exactCopyCohorts,
  funnels,
  generationPolicies,
  generationExactCopyHashes,
  modelRoutes,
  modelRouteVersions,
  products,
  promptTemplates,
  promptVersions,
} from "~/lib/db/schema";
import {
  generationConfigurationCommandSchema,
  type GenerationConfigurationCommand,
} from "~/schemas/generation-configuration";
import type {
  GenerationPolicyId,
  ModelRouteVersionId,
  PromptVersionId,
} from "~/schemas/generation-config";
import { EXACT_COPY_EVIDENCE_COMPARISON_LIMIT } from "~/schemas/novelty";

export interface GenerationConfigurationSnapshot {
  readonly products: ReadonlyArray<typeof products.$inferSelect>;
  readonly audiences: ReadonlyArray<typeof audiences.$inferSelect>;
  readonly funnels: ReadonlyArray<typeof funnels.$inferSelect>;
  readonly brandRules: ReadonlyArray<typeof brandRules.$inferSelect>;
  readonly claimRules: ReadonlyArray<typeof claimRules.$inferSelect>;
  readonly promptTemplates: ReadonlyArray<typeof promptTemplates.$inferSelect>;
  readonly promptVersions: ReadonlyArray<typeof promptVersions.$inferSelect>;
  readonly modelRoutes: ReadonlyArray<typeof modelRoutes.$inferSelect>;
  readonly modelRouteVersions: ReadonlyArray<
    typeof modelRouteVersions.$inferSelect
  >;
  readonly policies: ReadonlyArray<typeof generationPolicies.$inferSelect>;
  readonly exactCopyCohorts: ReadonlyArray<
    typeof exactCopyCohorts.$inferSelect
  >;
}

export async function loadGenerationConfiguration(
  db: Database,
  auth: AccessAuthContext,
): Promise<GenerationConfigurationSnapshot> {
  requireAdmin(auth);
  const [
    productRows,
    audienceRows,
    funnelRows,
    brandRows,
    claimRows,
    templateRows,
    promptRows,
    routeRows,
    routeVersionRows,
    policyRows,
    cohortRows,
  ] = await Promise.all([
    db.select().from(products).orderBy(asc(products.name)),
    db.select().from(audiences).orderBy(asc(audiences.name)),
    db.select().from(funnels).orderBy(asc(funnels.name)),
    db.select().from(brandRules).orderBy(asc(brandRules.title)),
    db.select().from(claimRules).orderBy(asc(claimRules.createdAt)),
    db.select().from(promptTemplates).orderBy(asc(promptTemplates.name)),
    db.select().from(promptVersions).orderBy(asc(promptVersions.createdAt)),
    db.select().from(modelRoutes).orderBy(asc(modelRoutes.routeKey)),
    db
      .select()
      .from(modelRouteVersions)
      .orderBy(asc(modelRouteVersions.createdAt)),
    db
      .select()
      .from(generationPolicies)
      .orderBy(asc(generationPolicies.createdAt)),
    db.select().from(exactCopyCohorts).orderBy(asc(exactCopyCohorts.createdAt)),
  ]);
  return {
    products: productRows,
    audiences: audienceRows,
    funnels: funnelRows,
    brandRules: brandRows,
    claimRules: claimRows,
    promptTemplates: templateRows,
    promptVersions: promptRows,
    modelRoutes: routeRows,
    modelRouteVersions: routeVersionRows,
    policies: policyRows,
    exactCopyCohorts: cohortRows,
  };
}

export async function applyGenerationConfigurationCommand(
  db: Database | DatabaseTransaction,
  auth: AccessAuthContext,
  input: unknown,
): Promise<{ readonly id: string; readonly action: string }> {
  requireAdmin(auth);
  const command = generationConfigurationCommandSchema.parse(input);
  return db.transaction((tx) => execute(tx, auth, command));
}

async function execute(
  tx: DatabaseTransaction,
  auth: AccessAuthContext,
  command: GenerationConfigurationCommand,
): Promise<{ readonly id: string; readonly action: string }> {
  switch (command.kind) {
    case "create_product":
      return created(
        tx,
        auth,
        "generation_config.product.created",
        "product",
        await insertOne(
          tx.insert(products).values({
            name: command.name,
            description: command.description,
            createdByUserId: auth.userId,
          }),
          products.id,
        ),
      );
    case "create_audience":
      return created(
        tx,
        auth,
        "generation_config.audience.created",
        "audience",
        await insertOne(
          tx.insert(audiences).values({
            name: command.name,
            description: command.description,
            createdByUserId: auth.userId,
          }),
          audiences.id,
        ),
      );
    case "create_funnel":
      return created(
        tx,
        auth,
        "generation_config.funnel.created",
        "funnel",
        await insertOne(
          tx.insert(funnels).values({
            name: command.name,
            destination: command.destination,
            description: command.description,
            createdByUserId: auth.userId,
          }),
          funnels.id,
        ),
      );
    case "create_brand_rule":
      return createBrandRule(tx, auth, command);
    case "create_claim_rule":
      return createClaimRule(tx, auth, command);
    case "create_prompt_template":
      return createPromptTemplate(tx, auth, command);
    case "create_prompt_version":
      return created(
        tx,
        auth,
        "generation_config.prompt_version.created",
        "prompt_version",
        await insertOne(
          tx.insert(promptVersions).values({
            promptTemplateId: command.promptTemplateId,
            versionLabel: command.versionLabel,
            content: command.content,
            createdByUserId: auth.userId,
          }),
          promptVersions.id,
        ),
      );
    case "create_model_route":
      return created(
        tx,
        auth,
        "generation_config.model_route.created",
        "model_route",
        await insertOne(
          tx.insert(modelRoutes).values({
            routeKey: command.routeKey,
            description: command.description,
            createdByUserId: auth.userId,
          }),
          modelRoutes.id,
        ),
      );
    case "create_model_route_version":
      return created(
        tx,
        auth,
        "generation_config.model_route_version.created",
        "model_route_version",
        await insertOne(
          tx.insert(modelRouteVersions).values({
            modelRouteId: command.modelRouteId,
            versionLabel: command.versionLabel,
            model: command.model,
            parameters: command.parameters,
            createdByUserId: auth.userId,
          }),
          modelRouteVersions.id,
        ),
      );
    case "create_generation_policy":
      return created(
        tx,
        auth,
        "generation_config.policy.created",
        "generation_policy",
        await insertOne(
          tx.insert(generationPolicies).values({
            versionLabel: command.versionLabel,
            config: command.config,
            createdByUserId: auth.userId,
          }),
          generationPolicies.id,
        ),
      );
    case "activate_prompt_version":
      return activatePromptVersion(tx, auth, command.id);
    case "activate_model_route_version":
      return activateModelRouteVersion(tx, auth, command.id);
    case "activate_generation_policy":
      return activatePolicy(tx, auth, command.id);
    case "create_exact_copy_cohort":
      return rotateExactCopyCohort(tx, auth, command);
    case "retire_product":
      return retireProduct(tx, auth, command.id);
    case "retire_audience":
      return retireAudience(tx, auth, command.id);
    case "retire_funnel":
      return retireFunnel(tx, auth, command.id);
    case "retire_brand_rule":
      return retireBrandRule(tx, auth, command.id);
    case "retire_claim_rule":
      return retireClaimRule(tx, auth, command.id);
  }
}

async function createBrandRule(
  tx: DatabaseTransaction,
  auth: AccessAuthContext,
  command: Extract<
    GenerationConfigurationCommand,
    { kind: "create_brand_rule" }
  >,
): Promise<{ readonly id: string; readonly action: string }> {
  await requireRuleAuthorityBudget(tx, { brandRule: command.ruleText });
  return created(
    tx,
    auth,
    "generation_config.brand_rule.created",
    "brand_rule",
    await insertOne(
      tx.insert(brandRules).values({
        title: command.title,
        ruleText: command.ruleText,
        createdByUserId: auth.userId,
      }),
      brandRules.id,
    ),
  );
}

async function createClaimRule(
  tx: DatabaseTransaction,
  auth: AccessAuthContext,
  command: Extract<
    GenerationConfigurationCommand,
    { kind: "create_claim_rule" }
  >,
): Promise<{ readonly id: string; readonly action: string }> {
  await requireRuleAuthorityBudget(tx, {
    claimRule: {
      productId: command.productId,
      kind: command.ruleKind,
      text: command.claimText,
    },
  });
  return created(
    tx,
    auth,
    "generation_config.claim_rule.created",
    "claim_rule",
    await insertOne(
      tx.insert(claimRules).values({
        productId: command.productId,
        kind: command.ruleKind,
        claimText: command.claimText,
        createdByUserId: auth.userId,
      }),
      claimRules.id,
    ),
  );
}

/**
 * Serialize all writers before measuring. A pair of individually valid admin
 * commands must not race past the one aggregate provider-authority budget.
 */
async function requireRuleAuthorityBudget(
  tx: DatabaseTransaction,
  addition:
    | { readonly brandRule: string }
    | {
        readonly claimRule: {
          readonly productId: string | null;
          readonly kind: "required" | "prohibited";
          readonly text: string;
        };
      },
): Promise<void> {
  await tx.execute(
    sql`LOCK TABLE ${brandRules}, ${claimRules} IN EXCLUSIVE MODE`,
  );
  const [brandRows, claimRows] = await Promise.all([
    tx
      .select({ text: brandRules.ruleText })
      .from(brandRules)
      .where(eq(brandRules.status, "active"))
      .orderBy(asc(brandRules.createdAt), asc(brandRules.id)),
    tx
      .select({
        productId: claimRules.productId,
        kind: claimRules.kind,
        text: claimRules.claimText,
      })
      .from(claimRules)
      .where(eq(claimRules.status, "active"))
      .orderBy(asc(claimRules.createdAt), asc(claimRules.id)),
  ]);
  const violation = generationRuleAuthorityBudgetViolation({
    brandRules: [
      ...brandRows.map((row) => row.text),
      ...("brandRule" in addition ? [addition.brandRule] : []),
    ],
    claimRules: [
      ...claimRows,
      ...("claimRule" in addition ? [addition.claimRule] : []),
    ],
  });
  if (violation !== null) {
    throw new Response(
      "The active brand and claim authority exceeds the generation budget. Retire a rule before adding another.",
      { status: 409 },
    );
  }
}

async function createPromptTemplate(
  tx: DatabaseTransaction,
  auth: AccessAuthContext,
  command: Extract<
    GenerationConfigurationCommand,
    { kind: "create_prompt_template" }
  >,
): Promise<{ readonly id: string; readonly action: string }> {
  // Context resolution deliberately requires exactly one active template for
  // a deliverable. The lock gives concurrent admins an authored conflict;
  // the partial unique index is the database backstop for every other writer.
  await tx.execute(sql`LOCK TABLE ${promptTemplates} IN EXCLUSIVE MODE`);
  const existing = await tx
    .select({ id: promptTemplates.id })
    .from(promptTemplates)
    .where(
      and(
        eq(promptTemplates.deliverableKind, command.deliverableKind),
        eq(promptTemplates.status, "active"),
      ),
    )
    .limit(1);
  if (existing.length > 0) {
    throw new Response(
      "This deliverable already has its governed prompt template.",
      { status: 409 },
    );
  }
  return created(
    tx,
    auth,
    "generation_config.prompt_template.created",
    "prompt_template",
    await insertOne(
      tx.insert(promptTemplates).values({
        deliverableKind: command.deliverableKind,
        name: command.name,
        createdByUserId: auth.userId,
      }),
      promptTemplates.id,
    ),
  );
}

// Drizzle's insert builder is intentionally accepted structurally here so
// each command keeps its table-specific input inference above.
async function insertOne(
  builder: {
    returning(selection: { id: unknown }): Promise<Array<{ id: string }>>;
  },
  idColumn: unknown,
): Promise<string> {
  const rows = await builder.returning({ id: idColumn });
  const row = rows[0];
  if (row === undefined)
    throw new Error("Configuration insert returned no row.");
  return row.id;
}

async function created(
  tx: DatabaseTransaction,
  auth: AccessAuthContext,
  action: string,
  targetType: string,
  id: string,
): Promise<{ readonly id: string; readonly action: string }> {
  await recordAuditEvent(tx, {
    actor: { kind: "user", userId: auth.userId },
    action,
    targetType,
    targetId: id,
  });
  return { id, action };
}

async function activatePromptVersion(
  tx: DatabaseTransaction,
  auth: AccessAuthContext,
  id: PromptVersionId,
): Promise<{ readonly id: string; readonly action: string }> {
  const rows = await tx
    .select({
      ownerId: promptVersions.promptTemplateId,
      status: promptVersions.status,
    })
    .from(promptVersions)
    .where(eq(promptVersions.id, id))
    .limit(1)
    .for("update");
  const target = rows[0];
  if (target === undefined)
    throw new Response("Prompt version not found.", { status: 404 });
  if (target.status === "retired")
    throw new Response("A retired version cannot be activated.", {
      status: 409,
    });
  if (target.status !== "active") {
    await tx
      .update(promptVersions)
      .set({ status: "retired", retiredAt: sql`now()` })
      .where(
        and(
          eq(promptVersions.promptTemplateId, target.ownerId),
          eq(promptVersions.status, "active"),
          ne(promptVersions.id, id),
        ),
      );
    await tx
      .update(promptVersions)
      .set({ status: "active", retiredAt: null })
      .where(
        and(eq(promptVersions.id, id), eq(promptVersions.status, "draft")),
      );
  }
  const action = "generation_config.prompt_version.activated";
  await recordAuditEvent(tx, {
    actor: { kind: "user", userId: auth.userId },
    action,
    targetType: "prompt_version",
    targetId: id,
    metadata: { previousStatus: target.status, currentStatus: "active" },
  });
  return { id, action };
}

async function activateModelRouteVersion(
  tx: DatabaseTransaction,
  auth: AccessAuthContext,
  id: ModelRouteVersionId,
): Promise<{ readonly id: string; readonly action: string }> {
  const rows = await tx
    .select({
      ownerId: modelRouteVersions.modelRouteId,
      status: modelRouteVersions.status,
    })
    .from(modelRouteVersions)
    .where(eq(modelRouteVersions.id, id))
    .limit(1)
    .for("update");
  const target = rows[0];
  if (target === undefined)
    throw new Response("Model-route version not found.", { status: 404 });
  if (target.status === "retired")
    throw new Response("A retired version cannot be activated.", {
      status: 409,
    });
  if (target.status !== "active") {
    await tx
      .update(modelRouteVersions)
      .set({ status: "retired", retiredAt: sql`now()` })
      .where(
        and(
          eq(modelRouteVersions.modelRouteId, target.ownerId),
          eq(modelRouteVersions.status, "active"),
          ne(modelRouteVersions.id, id),
        ),
      );
    await tx
      .update(modelRouteVersions)
      .set({ status: "active", retiredAt: null })
      .where(
        and(
          eq(modelRouteVersions.id, id),
          eq(modelRouteVersions.status, "draft"),
        ),
      );
  }
  const action = "generation_config.model_route_version.activated";
  await recordAuditEvent(tx, {
    actor: { kind: "user", userId: auth.userId },
    action,
    targetType: "model_route_version",
    targetId: id,
    metadata: { previousStatus: target.status, currentStatus: "active" },
  });
  return { id, action };
}

async function activatePolicy(
  tx: DatabaseTransaction,
  auth: AccessAuthContext,
  id: GenerationPolicyId,
): Promise<{ readonly id: string; readonly action: string }> {
  await tx.execute(sql`LOCK TABLE ${generationPolicies} IN EXCLUSIVE MODE`);
  const rows = await tx
    .select({ status: generationPolicies.status })
    .from(generationPolicies)
    .where(eq(generationPolicies.id, id))
    .limit(1);
  const target = rows[0];
  if (target === undefined)
    throw new Response("Generation policy not found.", { status: 404 });
  if (target.status === "retired")
    throw new Response("A retired policy cannot be activated.", {
      status: 409,
    });
  if (target.status !== "active") {
    await tx
      .update(generationPolicies)
      .set({ status: "retired", retiredAt: sql`now()` })
      .where(
        and(
          eq(generationPolicies.status, "active"),
          ne(generationPolicies.id, id),
        ),
      );
    await tx
      .update(generationPolicies)
      .set({ status: "active", retiredAt: null })
      .where(
        and(
          eq(generationPolicies.id, id),
          eq(generationPolicies.status, "draft"),
        ),
      );
  }
  const action = "generation_config.policy.activated";
  await recordAuditEvent(tx, {
    actor: { kind: "user", userId: auth.userId },
    action,
    targetType: "generation_policy",
    targetId: id,
    metadata: { previousStatus: target.status, currentStatus: "active" },
  });
  return { id, action };
}

async function rotateExactCopyCohort(
  tx: DatabaseTransaction,
  auth: AccessAuthContext,
  command: Extract<
    GenerationConfigurationCommand,
    { kind: "create_exact_copy_cohort" }
  >,
): Promise<{ readonly id: string; readonly action: string }> {
  await tx.execute(sql`LOCK TABLE ${exactCopyCohorts} IN EXCLUSIVE MODE`);
  const protectedCohorts = await tx
    .select({
      canonicalizerVersion: exactCopyCohorts.canonicalizerVersion,
      hashAlgorithmVersion: exactCopyCohorts.hashAlgorithmVersion,
      keyVersion: exactCopyCohorts.keyVersion,
      status: exactCopyCohorts.status,
    })
    .from(exactCopyCohorts)
    .where(
      exists(
        tx
          .select({ id: generationExactCopyHashes.id })
          .from(generationExactCopyHashes)
          .where(
            and(
              eq(
                generationExactCopyHashes.exactCopyCohortId,
                exactCopyCohorts.id,
              ),
              gt(generationExactCopyHashes.protectedUntil, sql`now()`),
            ),
          ),
      ),
    )
    // Fifty protected cohorts already leave no evidence slot for the new
    // current cohort, so the bounded query contains everything needed to
    // reject an over-capacity rotation.
    .limit(EXACT_COPY_EVIDENCE_COMPARISON_LIMIT);
  const violation = exactCopyCohortRotationViolation({
    protectedCohorts,
    proposed: command,
    keys: getExactCopyKeyResolver(),
  });
  if (violation === "evidence_capacity_exceeded") {
    throw new Response(
      "The exact-copy cohort cannot rotate because protected cohorts already fill the evidence capacity.",
      { status: 409 },
    );
  }
  if (violation === "cohort_unavailable") {
    throw new Response(
      "The exact-copy cohort cannot rotate until every protected and proposed implementation and secret key version is available.",
      { status: 409 },
    );
  }
  await tx
    .update(exactCopyCohorts)
    .set({ status: "superseded" })
    .where(eq(exactCopyCohorts.status, "current"));
  const id = await insertOne(
    tx.insert(exactCopyCohorts).values({
      canonicalizerVersion: command.canonicalizerVersion,
      hashAlgorithmVersion: command.hashAlgorithmVersion,
      keyVersion: command.keyVersion,
      createdByUserId: auth.userId,
    }),
    exactCopyCohorts.id,
  );
  return created(
    tx,
    auth,
    "generation_config.exact_copy_cohort.rotated",
    "exact_copy_cohort",
    id,
  );
}

type RotationCohort = {
  readonly canonicalizerVersion: string;
  readonly hashAlgorithmVersion: string;
  readonly keyVersion: string;
  readonly status?: string;
};

/**
 * Checks the exact set an evaluator will require after a rotation. The caller
 * must hold the cohort table's EXCLUSIVE lock while loading protected cohorts
 * and applying the result, matching evaluators' SHARE lock.
 */
export function exactCopyCohortRotationViolation(input: {
  readonly protectedCohorts: readonly RotationCohort[];
  readonly proposed: RotationCohort;
  readonly keys: ExactCopyKeyResolver;
}): "evidence_capacity_exceeded" | "cohort_unavailable" | null {
  const prospective = [...input.protectedCohorts, input.proposed];
  if (prospective.length > EXACT_COPY_EVIDENCE_COMPARISON_LIMIT) {
    return "evidence_capacity_exceeded";
  }
  const unavailable = prospective.some(
    (cohort) =>
      cohort.status === "retired" ||
      DEFAULT_EXACT_COPY_IMPLEMENTATIONS.canonicalizers.get(
        cohort.canonicalizerVersion,
      ) === undefined ||
      DEFAULT_EXACT_COPY_IMPLEMENTATIONS.hashers.get(
        cohort.hashAlgorithmVersion,
      ) === undefined ||
      input.keys.resolve(cohort.keyVersion) === undefined,
  );
  return unavailable ? "cohort_unavailable" : null;
}

async function auditedRetirement(
  tx: DatabaseTransaction,
  auth: AccessAuthContext,
  id: string,
  targetType: string,
): Promise<{ readonly id: string; readonly action: string }> {
  const action = `generation_config.${targetType}.retired`;
  await recordAuditEvent(tx, {
    actor: { kind: "user", userId: auth.userId },
    action,
    targetType,
    targetId: id,
  });
  return { id, action };
}

async function retireProduct(
  tx: DatabaseTransaction,
  auth: AccessAuthContext,
  id: Extract<GenerationConfigurationCommand, { kind: "retire_product" }>["id"],
): Promise<{ readonly id: string; readonly action: string }> {
  const rows = await tx
    .update(products)
    .set({ status: "retired", retiredAt: sql`now()` })
    .where(and(eq(products.id, id), eq(products.status, "active")))
    .returning({ id: products.id });
  requireRetired(rows);
  return auditedRetirement(tx, auth, id, "product");
}

async function retireAudience(
  tx: DatabaseTransaction,
  auth: AccessAuthContext,
  id: Extract<
    GenerationConfigurationCommand,
    { kind: "retire_audience" }
  >["id"],
): Promise<{ readonly id: string; readonly action: string }> {
  const rows = await tx
    .update(audiences)
    .set({ status: "retired", retiredAt: sql`now()` })
    .where(and(eq(audiences.id, id), eq(audiences.status, "active")))
    .returning({ id: audiences.id });
  requireRetired(rows);
  return auditedRetirement(tx, auth, id, "audience");
}

async function retireFunnel(
  tx: DatabaseTransaction,
  auth: AccessAuthContext,
  id: Extract<GenerationConfigurationCommand, { kind: "retire_funnel" }>["id"],
): Promise<{ readonly id: string; readonly action: string }> {
  const rows = await tx
    .update(funnels)
    .set({ status: "retired", retiredAt: sql`now()` })
    .where(and(eq(funnels.id, id), eq(funnels.status, "active")))
    .returning({ id: funnels.id });
  requireRetired(rows);
  return auditedRetirement(tx, auth, id, "funnel");
}

async function retireBrandRule(
  tx: DatabaseTransaction,
  auth: AccessAuthContext,
  id: Extract<
    GenerationConfigurationCommand,
    { kind: "retire_brand_rule" }
  >["id"],
): Promise<{ readonly id: string; readonly action: string }> {
  const rows = await tx
    .update(brandRules)
    .set({ status: "retired", retiredAt: sql`now()` })
    .where(and(eq(brandRules.id, id), eq(brandRules.status, "active")))
    .returning({ id: brandRules.id });
  requireRetired(rows);
  return auditedRetirement(tx, auth, id, "brand_rule");
}

async function retireClaimRule(
  tx: DatabaseTransaction,
  auth: AccessAuthContext,
  id: Extract<
    GenerationConfigurationCommand,
    { kind: "retire_claim_rule" }
  >["id"],
): Promise<{ readonly id: string; readonly action: string }> {
  const rows = await tx
    .update(claimRules)
    .set({ status: "retired", retiredAt: sql`now()` })
    .where(and(eq(claimRules.id, id), eq(claimRules.status, "active")))
    .returning({ id: claimRules.id });
  requireRetired(rows);
  return auditedRetirement(tx, auth, id, "claim_rule");
}

function requireRetired(rows: readonly unknown[]): void {
  if (rows.length === 0) {
    throw new Response("Active configuration record not found.", {
      status: 404,
    });
  }
}

function requireAdmin(auth: AccessAuthContext): void {
  if (!hasAccessScope(auth.scopes, "admin")) {
    throw new Response("Administrator access is required.", {
      status: 403,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
}
