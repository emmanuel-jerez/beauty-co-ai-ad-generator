import { getTableConfig, PgDialect, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { APPROVAL_STATUSES } from "~/schemas/approval";
import {
  ASSET_DERIVATIVE_CONTENT_TYPES,
  ASSET_DERIVATIVE_KINDS,
  ASSET_PROCESSING_STATUSES,
  ASSET_PURPOSES,
  ASSET_REFERENCE_STATUSES,
  ASSET_RETENTION_CLASSES,
} from "~/schemas/asset";
import { AUDIT_ACTOR_KINDS } from "~/schemas/audit";
import { CONCEPT_OUTCOMES } from "~/schemas/creative-memory";
import { EXPORT_STATUSES } from "~/schemas/export";
import {
  GENERATION_ATTEMPT_STATUSES,
  GENERATION_DELIVERABLE_KINDS,
  GENERATION_OUTPUT_FILE_CONTENT_TYPES,
  GENERATION_OUTPUT_FILE_KINDS,
  GENERATION_PROVIDER_OPERATION_KINDS,
  GENERATION_PROVIDER_OPERATION_STATUSES,
  GENERATION_SOURCE_KINDS,
  GENERATION_SOURCE_PURPOSES,
  GENERATION_SOURCE_SELECTION_METHODS,
} from "~/schemas/generation";
import {
  CLAIM_RULE_KINDS,
  EMBEDDING_DISTANCE_FUNCTIONS,
  GOVERNED_RECORD_STATUSES,
  GOVERNED_VERSION_STATUSES,
} from "~/schemas/generation-config";
import {
  EXACT_COPY_COHORT_STATUSES,
  FINGERPRINT_SUBJECTS,
  NOVELTY_DECISION_STAGES,
  NOVELTY_OUTCOMES,
  NOVELTY_RESERVATION_STATUSES,
} from "~/schemas/novelty";
import { OUTBOX_EVENT_STATUSES } from "~/schemas/outbox";
import {
  WORKFLOW_BUSINESS_STATUSES,
  WORKFLOW_EXECUTION_BINDING_KINDS,
} from "~/schemas/workflow";
import {
  PROVIDER_INGESTION_STATUSES,
  RETRIEVAL_PROJECTION_DESIRED_STATES,
  RETRIEVAL_PROJECTION_OPERATION_KINDS,
  RETRIEVAL_PROJECTION_OPERATION_STATUSES,
  RETRIEVAL_PROJECTION_STATUSES,
} from "~/schemas/retrieval-projection";
import { STORAGE_CONTENT_TYPES } from "~/schemas/storage";
import {
  IMAGE_REPRESENTATION_JOB_STATUSES,
  IMAGE_REPRESENTATION_KINDS,
} from "~/schemas/image-representation";

import * as schema from "./schema";
import {
  approvals,
  assetDerivatives,
  assetImageRepresentationJobs,
  assetImageRepresentations,
  assetRetrievalProjectionOperations,
  assetRetrievalProjections,
  assets,
  audiences,
  auditEvents,
  blobUploadIntents,
  brandRules,
  claimRules,
  exactCopyCohorts,
  exportPackages,
  funnels,
  generationAttempts,
  generationConceptCooldowns,
  generationExactCopyHashes,
  generationFingerprints,
  generationNoveltyDecisions,
  generationNoveltyReservations,
  generationOutputFileWriteIntents,
  generationOutputFiles,
  generationOutputs,
  generationPolicies,
  generationProviderOperations,
  generationReuseAuthorizations,
  generationSources,
  generationWorkflows,
  modelRoutes,
  modelRouteVersions,
  outboxEvents,
  products,
  promptTemplates,
  promptVersions,
  users,
} from "./schema";

/**
 * Structural checks that need no database, so they run in `pnpm test` and in
 * CI rather than only when someone asks for a Neon branch.
 *
 * `schema.db.test.ts` proves the constraints really reject bad values. What
 * this file covers is the shape of the schema itself: which tables exist, and
 * whether the constraints this repository's prose promises are actually
 * declared. The two are different failure modes — a constraint that exists and
 * does not bite, and a constraint nobody wrote.
 */

function tableNames(): string[] {
  const names: string[] = [];
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) names.push(getTableConfig(value).name);
  }
  return names.sort();
}

function constraintSql(table: PgTable, name: string): string {
  const { checks, name: tableName } = getTableConfig(table);
  const constraint = checks.find((check) => check.name === name);
  if (constraint === undefined) {
    throw new Error(
      `${tableName} has no CHECK named ${name}. Found: ${checks.map((check) => check.name).join(", ") || "none"}`,
    );
  }
  return new PgDialect().sqlToQuery(constraint.value).sql;
}

/** The values a `col IN ('a', 'b')` constraint allows. */
function allowedValues(sql: string): string[] {
  return [...sql.matchAll(/'([^']*)'/gu)].map((match) => match[1] ?? "").sort();
}

describe("schema surface", () => {
  it("declares exactly the Phase 1, Phase 2, Phase 3, and Phase 4 slices", () => {
    // The list is asserted rather than counted so that adding a table is a
    // decision someone records here. The organization model this replaced was
    // two more tables that nothing read; the check that would have made their
    // disuse visible is this one.
    expect(tableNames()).toEqual([
      "approvals",
      "asset_derivatives",
      "asset_image_representation_jobs",
      "asset_image_representations",
      "asset_retrieval_projection_operations",
      "asset_retrieval_projections",
      "assets",
      "audiences",
      "audit_events",
      "blob_upload_intents",
      "brand_rules",
      "claim_rules",
      "exact_copy_cohorts",
      "exports",
      "funnels",
      "generation_attempts",
      "generation_concept_cooldowns",
      "generation_exact_copy_hashes",
      "generation_fingerprints",
      "generation_novelty_decisions",
      "generation_novelty_reservations",
      "generation_output_file_write_intents",
      "generation_output_files",
      "generation_outputs",
      "generation_policies",
      "generation_provider_operations",
      "generation_reuse_authorizations",
      "generation_sources",
      "generation_workflows",
      "model_route_versions",
      "model_routes",
      "outbox_events",
      "products",
      "prompt_templates",
      "prompt_versions",
      "users",
    ]);
  });

  it("restricts every foreign key, so no deletion silently erases history", () => {
    // One rule for the whole schema rather than a per-table ritual: history
    // and lineage never cascade (rules/db.md). The one table with no keys at
    // all — outbox_events — asserts that fact in its own describe.
    for (const value of Object.values(schema)) {
      if (!(value instanceof PgTable)) continue;
      const config = getTableConfig(value);
      for (const foreignKey of config.foreignKeys) {
        expect(
          foreignKey.onDelete,
          `${config.name}.${foreignKey.getName()} must restrict deletes.`,
        ).toBe("restrict");
      }
    }
  });

  it("stores no role or scope in any table", () => {
    // Authorization reads the Clerk session token, never a row. A column named
    // for a role would be the first step back toward a database that can grant
    // access — see app/lib/auth/access-scopes.ts.
    //
    // Every table, not just `users`, and that is what settled the open question
    // audit recording raised: copying the session's scopes onto each audit row
    // would put an access scope in Postgres, one join away from becoming a
    // stored permission. Product brief §20 decides it the same way — an audit
    // event names its actor and not the authority they held.
    const forbidden: readonly string[] = [
      "role",
      "roles",
      "scope",
      "scopes",
      "access_scope",
      "access_scopes",
      "permission",
      "permissions",
    ];

    for (const value of Object.values(schema)) {
      if (!(value instanceof PgTable)) continue;
      const config = getTableConfig(value);
      for (const column of config.columns) {
        expect(
          forbidden,
          `${config.name}.${column.name} names an authorization concept, which no table may store.`,
        ).not.toContain(column.name);
      }
    }
  });
});

describe("asset retrieval projection constraints", () => {
  const projectionCheck = (name: string): string =>
    constraintSql(assetRetrievalProjections, name);
  const operationCheck = (name: string): string =>
    constraintSql(assetRetrievalProjectionOperations, name);

  it("keeps Zod and database state vocabularies aligned", () => {
    expect(
      allowedValues(
        projectionCheck("asset_retrieval_projections_desired_state_check"),
      ),
    ).toEqual([...RETRIEVAL_PROJECTION_DESIRED_STATES].sort());
    expect(
      allowedValues(
        projectionCheck("asset_retrieval_projections_status_check"),
      ),
    ).toEqual([...RETRIEVAL_PROJECTION_STATUSES].sort());
    expect(
      allowedValues(
        operationCheck("asset_retrieval_projection_operations_kind_check"),
      ),
    ).toEqual([...RETRIEVAL_PROJECTION_OPERATION_KINDS].sort());
    expect(
      allowedValues(
        operationCheck("asset_retrieval_projection_operations_status_check"),
      ),
    ).toEqual([...RETRIEVAL_PROJECTION_OPERATION_STATUSES].sort());
  });

  it("allows only provider ingestion states the boundary parses", () => {
    expect(
      allowedValues(
        projectionCheck("asset_retrieval_projections_ingestion_status_check"),
      ),
    ).toEqual([...PROVIDER_INGESTION_STATUSES].sort());
  });

  it("pairs claims, ready state, absence, and safe failures", () => {
    expect(
      projectionCheck("asset_retrieval_projections_claim_check"),
    ).toContain("claimed_at");
    expect(
      projectionCheck("asset_retrieval_projections_ready_check"),
    ).toContain("provider_file_id");
    expect(
      projectionCheck("asset_retrieval_projections_absent_check"),
    ).toContain("desired_state");
    expect(
      projectionCheck("asset_retrieval_projections_failure_check"),
    ).toContain("last_error_code");
    expect(
      operationCheck("asset_retrieval_projection_operations_failure_check"),
    ).toContain("last_error_code");
  });
});

describe("asset image representation constraints", () => {
  const representationCheck = (name: string): string =>
    constraintSql(assetImageRepresentations, name);
  const jobCheck = (name: string): string =>
    constraintSql(assetImageRepresentationJobs, name);

  it("allows exactly the versioned representation kinds the schema defines", () => {
    expect(
      allowedValues(
        representationCheck("asset_image_representations_kind_check"),
      ),
    ).toEqual([...IMAGE_REPRESENTATION_KINDS].sort());
    expect(
      allowedValues(jobCheck("asset_image_representation_jobs_kind_check")),
    ).toEqual([...IMAGE_REPRESENTATION_KINDS].sort());
  });

  it("keys immutable artifacts by asset, checksum, kind, and version", () => {
    const names = getTableConfig(assetImageRepresentations)
      .uniqueConstraints.map((constraint) => constraint.name)
      .sort();

    expect(names).toEqual([
      "uq_asset_image_representations_identity",
      "uq_asset_image_representations_provider_response",
    ]);
    expect(
      representationCheck("asset_image_representations_immutable_check"),
    ).toContain("updated_at");
  });

  it("records the prompt, schema, model route, response, and usage provenance", () => {
    const columns = getTableConfig(assetImageRepresentations).columns.map(
      (column) => column.name,
    );

    expect(columns).toEqual(
      expect.arrayContaining([
        "representation_version",
        "schema_version",
        "prompt_version",
        "model_route_version",
        "model",
        "provider_response_id",
        "usage",
        "source_checksum_sha256",
      ]),
    );
  });

  it("allows exactly the mutable job statuses the schema defines", () => {
    expect(
      allowedValues(jobCheck("asset_image_representation_jobs_status_check")),
    ).toEqual([...IMAGE_REPRESENTATION_JOB_STATUSES].sort());
  });

  it("pairs ready jobs with results and failed jobs with safe error codes", () => {
    expect(jobCheck("asset_image_representation_jobs_result_check")).toContain(
      "result_representation_id",
    );
    expect(jobCheck("asset_image_representation_jobs_failure_check")).toContain(
      "last_error_code",
    );
    expect(
      jobCheck("asset_image_representation_jobs_error_code_check"),
    ).toContain("'^[a-z][a-z0-9_]*$'");
  });

  it("keeps mutable work separate from immutable artifacts", () => {
    const artifactColumns = getTableConfig(
      assetImageRepresentations,
    ).columns.map((column) => column.name);
    const jobColumns = getTableConfig(assetImageRepresentationJobs).columns.map(
      (column) => column.name,
    );

    expect(artifactColumns).not.toEqual(
      expect.arrayContaining(["status", "attempt_count", "last_error_code"]),
    );
    expect(jobColumns).not.toEqual(
      expect.arrayContaining(["profile", "searchable_markdown", "usage"]),
    );
  });
});

describe("blob_upload_intents constraints", () => {
  it("allows exactly the processor-supported content types", () => {
    expect(
      allowedValues(
        constraintSql(
          blobUploadIntents,
          "blob_upload_intents_content_type_check",
        ),
      ),
    ).toEqual([...STORAGE_CONTENT_TYPES].sort());
  });

  it("pins every object to the server-generated quarantine layout", () => {
    const sql = constraintSql(
      blobUploadIntents,
      "blob_upload_intents_pathname_check",
    );

    expect(sql).toContain("^quarantine/");
    expect(sql).toContain("/original\\.");
  });

  it("pairs an expiry claim id with its timestamp", () => {
    const sql = constraintSql(
      blobUploadIntents,
      "blob_upload_intents_expiration_claim_check",
    );

    expect(sql).toContain("expiration_claim_id");
    expect(sql).toContain("expiration_claimed_at");
  });

  it("keeps ownership and asset linkage when their rows are deleted", () => {
    const foreignKeys = getTableConfig(blobUploadIntents)
      .foreignKeys.map((key) => ({
        name: key.getName(),
        onDelete: key.onDelete,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    expect(foreignKeys).toEqual([
      { name: "fk_blob_upload_intents_actor_user_id", onDelete: "restrict" },
      { name: "fk_blob_upload_intents_asset_id", onDelete: "restrict" },
    ]);
  });

  it("reserves the pathname and allows one intent per asset", () => {
    const names = getTableConfig(blobUploadIntents)
      .uniqueConstraints.map((constraint) => constraint.name)
      .sort();

    expect(names).toEqual([
      "uq_blob_upload_intents_asset_id",
      "uq_blob_upload_intents_pathname",
    ]);
  });
});

describe("assets constraints", () => {
  const checkSql = (name: string): string => constraintSql(assets, name);

  it("allows exactly the upload allowlist's content types", () => {
    // The same capability ceiling the intent table enforces: an asset cannot
    // claim a type the processor has no measured support for.
    expect(allowedValues(checkSql("assets_content_type_check"))).toEqual(
      [...STORAGE_CONTENT_TYPES].sort(),
    );
  });

  it("allows exactly the purposes app/schemas/asset.ts defines", () => {
    expect(allowedValues(checkSql("assets_purpose_check"))).toEqual(
      [...ASSET_PURPOSES].sort(),
    );
  });

  it("allows exactly the processing statuses app/schemas/asset.ts defines", () => {
    expect(allowedValues(checkSql("assets_processing_status_check"))).toEqual(
      [...ASSET_PROCESSING_STATUSES].sort(),
    );
  });

  it("allows exactly the reference statuses app/schemas/asset.ts defines", () => {
    expect(allowedValues(checkSql("assets_reference_status_check"))).toEqual(
      [...ASSET_REFERENCE_STATUSES].sort(),
    );
  });

  it("allows exactly the retention classes app/schemas/asset.ts defines", () => {
    expect(allowedValues(checkSql("assets_retention_class_check"))).toEqual(
      [...ASSET_RETENTION_CLASSES].sort(),
    );
  });

  it("requires a rejection to say why, and only a rejection", () => {
    // Stated as an equality, like the outbox's failed check: no silent loss,
    // and no stale reason surviving on a row that is not rejected.
    const sql = checkSql("assets_processing_rejection_check");

    expect(sql).toContain("'rejected'");
    expect(sql).toContain("processing_rejection_reason");
    expect(sql).toContain("IS NOT NULL");
  });

  it("requires the checksum of record before anything is ready", () => {
    const sql = checkSql("assets_ready_checksum_check");

    expect(sql).toContain("'ready'");
    expect(sql).toContain("checksum_sha256");
  });

  it("holds the checksum to lowercase hex SHA-256, never an ETag", () => {
    expect(checkSql("assets_checksum_sha256_check")).toContain(
      "'^[0-9a-f]{64}$'",
    );
  });

  it("lets only a ready asset stand anywhere with the Library", () => {
    // Invariant 3: a quarantined or rejected upload can be neither candidate
    // nor approved reference.
    const sql = checkSql("assets_reference_ready_check");

    expect(sql).toContain("'none'");
    expect(sql).toContain("'ready'");
  });

  it("ties the approval timestamp to the approver in both directions", () => {
    const sql = checkSql("assets_approval_pair_check");

    expect(sql).toContain("approved_at");
    expect(sql).toContain("approved_by_user_id");
  });

  it("ties approval facts to the approved and superseded states", () => {
    const sql = checkSql("assets_reference_approval_check");

    expect(sql).toContain("'approved'");
    expect(sql).toContain("'superseded'");
    expect(sql).toContain("approved_at");
  });

  it("makes Library admission grant permanence", () => {
    // Invariants 1 and 2: permanence is the explicit approval, nothing else.
    const sql = checkSql("assets_approved_permanent_check");

    expect(sql).toContain("'permanent'");
  });

  it("makes explicit Library admission the only way to grant permanence", () => {
    const sql = checkSql("assets_permanent_approved_check");

    expect(sql).toContain("'permanent'");
    expect(sql).toContain("'approved'");
    expect(sql).toContain("'superseded'");
  });

  it("ties supersession status to exactly one replacement", () => {
    const sql = checkSql("assets_superseded_replacement_check");

    expect(sql).toContain("'superseded'");
    expect(sql).toContain("superseded_by_asset_id");
    expect(sql).toContain("IS NOT NULL");
  });

  it("refuses self-supersession", () => {
    const sql = checkSql("assets_superseded_not_self_check");

    expect(sql).toContain("superseded_by_asset_id");
    expect(sql).toContain("id");
  });

  it("refuses an expiry date on a permanent asset", () => {
    const sql = checkSql("assets_permanent_expiry_check");

    expect(sql).toContain("'temporary'");
    expect(sql).toContain("expires_at");
  });

  it("refuses to lose authorship or approval history when a person is deleted", () => {
    const foreignKeys = getTableConfig(assets)
      .foreignKeys.map((key) => ({
        name: key.getName(),
        onDelete: key.onDelete,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    expect(foreignKeys).toEqual([
      { name: "fk_assets_approved_by_user_id", onDelete: "restrict" },
      { name: "fk_assets_created_by_user_id", onDelete: "restrict" },
      { name: "fk_assets_generated_from_output_file", onDelete: "restrict" },
      { name: "fk_assets_generated_from_output_id", onDelete: "restrict" },
      { name: "fk_assets_superseded_by_asset_id", onDelete: "restrict" },
    ]);
  });
});

describe("asset_derivatives constraints", () => {
  const checkSql = (name: string): string =>
    constraintSql(assetDerivatives, name);

  it("allows exactly the kinds app/schemas/asset.ts defines", () => {
    expect(allowedValues(checkSql("asset_derivatives_kind_check"))).toEqual(
      [...ASSET_DERIVATIVE_KINDS].sort(),
    );
  });

  it("allows exactly the safe raster formats, narrower than the upload allowlist", () => {
    // Invariant 8's teeth: whatever came in — SVG included — only JPEG, PNG,
    // or WebP comes out, so serving a derivative is safe by construction.
    const derivativeTypes = allowedValues(
      checkSql("asset_derivatives_content_type_check"),
    );

    expect(derivativeTypes).toEqual([...ASSET_DERIVATIVE_CONTENT_TYPES].sort());
    expect(STORAGE_CONTENT_TYPES).toEqual(
      expect.arrayContaining(derivativeTypes),
    );
    expect(derivativeTypes.length).toBeLessThan(STORAGE_CONTENT_TYPES.length);
  });

  it("pins every derivative to its own asset's previews prefix, named by kind", () => {
    const sql = checkSql("asset_derivatives_pathname_check");

    expect(sql).toContain("'^previews/'");
    expect(sql).toContain("asset_id");
    expect(sql).toContain("kind");
    expect(sql).toContain(String.raw`\.(jpg|png|webp)$`);
  });

  it("holds the derivative checksum to lowercase hex SHA-256", () => {
    expect(checkSql("asset_derivatives_checksum_sha256_check")).toContain(
      "'^[0-9a-f]{64}$'",
    );
  });

  it("declares the pathname and the per-kind slot unique by name", () => {
    const names = getTableConfig(assetDerivatives)
      .uniqueConstraints.map((constraint) => constraint.name)
      .sort();

    expect(names).toEqual([
      "uq_asset_derivatives_asset_kind",
      "uq_asset_derivatives_pathname",
    ]);
  });

  it("refuses to orphan stored bytes when an asset row is deleted", () => {
    const [foreignKey, ...rest] = getTableConfig(assetDerivatives).foreignKeys;

    expect(rest).toHaveLength(0);
    expect(foreignKey?.getName()).toBe("fk_asset_derivatives_asset_id");
    expect(foreignKey?.onDelete).toBe("restrict");
  });
});

describe("users constraints", () => {
  const checkSql = (name: string): string => constraintSql(users, name);

  it("normalizes email so uniqueness means one person", () => {
    // Without the lower/btrim requirement, `Ada@example.com` and
    // `ada@example.com` are two rows for one human and `uq_users_email` never
    // notices.
    const sql = checkSql("users_email_check");

    expect(sql).toContain("lower(");
    expect(sql).toContain("btrim(");
  });

  it("keeps the email shape test loose and identical to the Zod one", () => {
    // `app/schemas/clerk-identity.ts` promises a value its schema accepts is a
    // value Postgres accepts. The LIKE pattern is the half that lives here.
    expect(checkSql("users_email_check")).toContain("'%_@_%.__%'");
  });

  it("rejects a blank display name rather than storing an empty string", () => {
    expect(checkSql("users_display_name_check")).toContain("IS NULL");
    expect(checkSql("users_display_name_check")).toContain("btrim(");
  });

  it("rejects a blank Clerk identifier", () => {
    expect(checkSql("users_clerk_user_id_check")).toContain("btrim(");
  });

  it("declares both uniqueness rules by name", () => {
    const names = getTableConfig(users)
      .uniqueConstraints.map((constraint) => constraint.name)
      .sort();

    expect(names).toEqual(["uq_users_clerk_user_id", "uq_users_email"]);
  });
});

describe("audit_events constraints", () => {
  it("pairs a user actor with a user id and a system actor with neither", () => {
    // Spelled as one equality so neither half can be satisfied alone: no
    // anonymous "user" action, and no system action wearing someone's name.
    const sql = constraintSql(auditEvents, "audit_events_actor_check");

    expect(sql).toContain("'user'");
    expect(sql).toContain("IS NOT NULL");
  });

  it("allows exactly the actor kinds app/schemas/audit.ts defines", () => {
    // SQL cannot import the Zod enum, so this is what keeps the two from
    // drifting into a state where a value passes one and fails the other.
    expect(
      allowedValues(
        constraintSql(auditEvents, "audit_events_actor_kind_check"),
      ),
    ).toEqual([...AUDIT_ACTOR_KINDS].sort());
  });

  it("requires a dotted action namespace, with a literal separator", () => {
    // The escape is easy to lose between TypeScript and SQL, and a bare `.`
    // here would accept any character between the segments.
    expect(constraintSql(auditEvents, "audit_events_action_check")).toContain(
      String.raw`'^[a-z0-9_]+(\.[a-z0-9_]+)+$'`,
    );
  });

  it("keeps the table append-only for the application path", () => {
    // The ORM stamps updated_at from the clock on every UPDATE it issues, so
    // an update lands on a rejected write instead of a rewritten fact.
    const sql = constraintSql(auditEvents, "audit_events_append_only_check");

    expect(sql).toContain("updated_at");
    expect(sql).toContain("created_at");
  });

  it("refuses to lose history when a person is deleted", () => {
    const [foreignKey, ...rest] = getTableConfig(auditEvents).foreignKeys;

    expect(rest).toHaveLength(0);
    expect(foreignKey?.getName()).toBe("fk_audit_events_actor_user_id");
    // Never `cascade`: deleting a person must not delete the record of what
    // they did.
    expect(foreignKey?.onDelete).toBe("restrict");
  });
});

describe("outbox_events constraints", () => {
  it("allows exactly the statuses app/schemas/outbox.ts defines", () => {
    expect(
      allowedValues(constraintSql(outboxEvents, "outbox_events_status_check")),
    ).toEqual([...OUTBOX_EVENT_STATUSES].sort());
  });

  it("makes an idempotency key unique, which is what bounds an effect to once", () => {
    const names = getTableConfig(outboxEvents)
      .uniqueConstraints.map((constraint) => constraint.name)
      .sort();

    expect(names).toEqual(["uq_outbox_events_idempotency_key"]);
  });

  it("ties the dispatch timestamp to the dispatched status in both directions", () => {
    // Stated as an equality so "was this delivered" has one answer rather than
    // two that can disagree.
    const sql = constraintSql(outboxEvents, "outbox_events_dispatched_check");

    expect(sql).toContain("'dispatched'");
    expect(sql).toContain("IS NOT NULL");
  });

  it("requires a claimed row to know when it was claimed", () => {
    // What lets the reconciliation sweep tell a slow dispatcher from a dead one.
    expect(
      constraintSql(outboxEvents, "outbox_events_claimed_check"),
    ).toContain("'dispatching'");
  });

  it("requires a terminal failure to say why", () => {
    expect(constraintSql(outboxEvents, "outbox_events_failed_check")).toContain(
      "last_error",
    );
  });

  it("carries no foreign key, so no person's deletion can block dispatch", () => {
    expect(getTableConfig(outboxEvents).foreignKeys).toHaveLength(0);
  });
});

function partialUniqueIndexNames(table: PgTable): string[] {
  return getTableConfig(table)
    .indexes.filter((index) => index.config.unique)
    .map((index) => index.config.name ?? "")
    .sort();
}

describe("governed configuration constraints", () => {
  it("keeps every governed record's status vocabulary aligned with Zod", () => {
    const tables = [
      { table: products, name: "products" },
      { table: audiences, name: "audiences" },
      { table: funnels, name: "funnels" },
      { table: brandRules, name: "brand_rules" },
      { table: claimRules, name: "claim_rules" },
      { table: promptTemplates, name: "prompt_templates" },
      { table: modelRoutes, name: "model_routes" },
    ];

    for (const { table, name } of tables) {
      expect(
        allowedValues(constraintSql(table, `${name}_status_check`)),
        `${name}_status_check drifted from GOVERNED_RECORD_STATUSES`,
      ).toEqual([...GOVERNED_RECORD_STATUSES].sort());
    }
  });

  it("ties retirement to its timestamp on every governed table", () => {
    const tables = [
      { table: products, name: "products" },
      { table: audiences, name: "audiences" },
      { table: funnels, name: "funnels" },
      { table: brandRules, name: "brand_rules" },
      { table: claimRules, name: "claim_rules" },
      { table: promptTemplates, name: "prompt_templates" },
      { table: modelRoutes, name: "model_routes" },
      { table: promptVersions, name: "prompt_versions" },
      { table: modelRouteVersions, name: "model_route_versions" },
      { table: generationPolicies, name: "generation_policies" },
      { table: exactCopyCohorts, name: "exact_copy_cohorts" },
    ];

    for (const { table, name } of tables) {
      const sql = constraintSql(table, `${name}_retired_check`);
      expect(sql, `${name}_retired_check`).toContain("'retired'");
      expect(sql, `${name}_retired_check`).toContain("retired_at");
    }
  });

  it("allows exactly the claim rule kinds app/schemas/generation-config.ts defines", () => {
    expect(
      allowedValues(constraintSql(claimRules, "claim_rules_kind_check")),
    ).toEqual([...CLAIM_RULE_KINDS].sort());
  });

  it("keeps every versioned configuration's status vocabulary aligned with Zod", () => {
    for (const { table, name } of [
      { table: promptVersions, name: "prompt_versions" },
      { table: modelRouteVersions, name: "model_route_versions" },
      { table: generationPolicies, name: "generation_policies" },
    ]) {
      expect(
        allowedValues(constraintSql(table, `${name}_status_check`)),
        `${name}_status_check drifted from GOVERNED_VERSION_STATUSES`,
      ).toEqual([...GOVERNED_VERSION_STATUSES].sort());
    }
  });

  it("holds every version owner to at most one active version", () => {
    expect(partialUniqueIndexNames(promptTemplates)).toEqual([
      "uq_prompt_templates_active_deliverable",
    ]);
    expect(partialUniqueIndexNames(promptVersions)).toEqual([
      "uq_prompt_versions_active",
    ]);
    expect(partialUniqueIndexNames(modelRouteVersions)).toEqual([
      "uq_model_route_versions_active",
    ]);
    expect(partialUniqueIndexNames(generationPolicies)).toEqual([
      "uq_generation_policies_active",
    ]);
  });

  it("names governed identities unique so provenance stays resolvable", () => {
    expect(
      getTableConfig(promptVersions)
        .uniqueConstraints.map((constraint) => constraint.name)
        .sort(),
    ).toEqual(["uq_prompt_versions_identity"]);
    expect(
      getTableConfig(modelRouteVersions)
        .uniqueConstraints.map((constraint) => constraint.name)
        .sort(),
    ).toEqual(["uq_model_route_versions_identity"]);
    expect(
      getTableConfig(generationPolicies)
        .uniqueConstraints.map((constraint) => constraint.name)
        .sort(),
    ).toEqual(["uq_generation_policies_version_label"]);
  });
});

describe("exact copy cohort constraints", () => {
  it("allows exactly the cohort statuses app/schemas/novelty.ts defines", () => {
    expect(
      allowedValues(
        constraintSql(exactCopyCohorts, "exact_copy_cohorts_status_check"),
      ),
    ).toEqual([...EXACT_COPY_COHORT_STATUSES].sort());
  });

  it("holds the registry to one current cohort and unique component identity", () => {
    expect(partialUniqueIndexNames(exactCopyCohorts)).toEqual([
      "uq_exact_copy_cohorts_current",
    ]);
    expect(
      getTableConfig(exactCopyCohorts)
        .uniqueConstraints.map((constraint) => constraint.name)
        .sort(),
    ).toEqual(["uq_exact_copy_cohorts_identity"]);
  });

  it("stores cohort component versions, never a key", () => {
    const columns = getTableConfig(exactCopyCohorts).columns.map(
      (column) => column.name,
    );

    expect(columns).toEqual(
      expect.arrayContaining([
        "canonicalizer_version",
        "hash_algorithm_version",
        "key_version",
      ]),
    );
    expect(columns).not.toEqual(
      expect.arrayContaining(["key", "hash_key", "secret", "secret_key"]),
    );
  });
});

describe("generation_workflows constraints", () => {
  const checkSql = (name: string): string =>
    constraintSql(generationWorkflows, name);

  it("keeps Zod and database launch vocabularies aligned", () => {
    expect(
      allowedValues(checkSql("generation_workflows_status_check")),
    ).toEqual([...WORKFLOW_BUSINESS_STATUSES].sort());
    expect(
      allowedValues(checkSql("generation_workflows_execution_binding_check")),
    ).toEqual([...WORKFLOW_EXECUTION_BINDING_KINDS].sort());
    expect(
      allowedValues(checkSql("generation_workflows_deliverable_kind_check")),
    ).toEqual([...GENERATION_DELIVERABLE_KINDS].sort());
  });

  it("re-states the current closed launch state space as one CHECK", () => {
    // Queued work is unassigned or acknowledged; running and completed work
    // always has one owner; launch failure and cancellation preserve any binding.
    const sql = checkSql("generation_workflows_launch_state_check");

    expect(sql).toContain("'queued'");
    expect(sql).toContain("'acknowledged'");
    expect(sql).toContain("'owned'");
    expect(sql).toContain("'cancel-requested'");
  });

  it("binds the physical run id to the binding kind", () => {
    const sql = checkSql("generation_workflows_sdk_run_id_check");

    expect(sql).toContain("'unassigned'");
    expect(sql).toContain("sdk_run_id");
    expect(sql).toContain("btrim(");
  });

  it("ties the brief context and deadline to the deliverable kind", () => {
    expect(checkSql("generation_workflows_brief_kind_check")).toContain(
      "deliverableKind",
    );
    expect(checkSql("generation_workflows_deadline_check")).toContain(
      "creator_brief_deadline_at",
    );
  });

  it("pairs cancellation, failure, and terminal facts with their states", () => {
    expect(checkSql("generation_workflows_cancel_state_check")).toContain(
      "cancel_requested_at",
    );
    expect(checkSql("generation_workflows_failure_check")).toContain(
      "failure_code",
    );
    expect(checkSql("generation_workflows_terminal_check")).toContain(
      "terminal_at",
    );
  });

  it("launches at most one logical workflow per outbox event", () => {
    expect(
      getTableConfig(generationWorkflows)
        .uniqueConstraints.map((constraint) => constraint.name)
        .sort(),
    ).toEqual([
      "uq_generation_workflows_id_parent_output",
      "uq_generation_workflows_launch_event",
    ]);
  });

  it("persists iteration intent as a pair, proven against the parent's kind", () => {
    // Plan lead L-1: the parent output and the feedback that refines it live
    // on the fresh run from commit, together or not at all, and the parent's
    // deliverable kind is this workflow's kind through the composite key.
    const iteration = checkSql("generation_workflows_iteration_check");

    expect(iteration).toContain("parent_output_id");
    expect(iteration).toContain("iteration_feedback");
    expect(checkSql("generation_workflows_iteration_feedback_check")).toContain(
      "btrim(",
    );

    const parentKind = getTableConfig(generationWorkflows).foreignKeys.find(
      (key) => key.getName() === "fk_generation_workflows_parent_output_kind",
    );
    expect(parentKind).toBeDefined();
    expect(
      parentKind?.reference().columns.map((column) => column.name),
    ).toEqual(["parent_output_id", "deliverable_kind"]);
    expect(
      parentKind?.reference().foreignColumns.map((column) => column.name),
    ).toEqual(["id", "deliverable_kind"]);
  });
});

describe("generation_sources constraints", () => {
  const checkSql = (name: string): string =>
    constraintSql(generationSources, name);

  it("keeps Zod and database source vocabularies aligned", () => {
    expect(allowedValues(checkSql("generation_sources_kind_check"))).toEqual(
      [...GENERATION_SOURCE_KINDS].sort(),
    );
    expect(allowedValues(checkSql("generation_sources_purpose_check"))).toEqual(
      [...GENERATION_SOURCE_PURPOSES].sort(),
    );
    expect(
      allowedValues(checkSql("generation_sources_selection_method_check")),
    ).toEqual([...GENERATION_SOURCE_SELECTION_METHODS].sort());
  });

  it("ties asset identity, exact bytes, and pasted text to the source kind", () => {
    expect(checkSql("generation_sources_asset_check")).toContain("asset_id");
    expect(checkSql("generation_sources_checksum_pair_check")).toContain(
      "asset_checksum_sha256",
    );
    expect(checkSql("generation_sources_checksum_check")).toContain(
      "'^[0-9a-f]{64}$'",
    );
    expect(checkSql("generation_sources_pasted_text_check")).toContain(
      "pasted_text",
    );
  });

  it("lets only Library references be semantically discovered", () => {
    const sql = checkSql("generation_sources_semantic_library_check");

    expect(sql).toContain("'exact'");
    expect(sql).toContain("'library_reference'");
  });
});

describe("generation_attempts constraints", () => {
  const checkSql = (name: string): string =>
    constraintSql(generationAttempts, name);

  it("allows exactly the attempt statuses app/schemas/generation.ts defines", () => {
    expect(allowedValues(checkSql("generation_attempts_status_check"))).toEqual(
      [...GENERATION_ATTEMPT_STATUSES].sort(),
    );
  });

  it("numbers attempts uniquely inside their workflow", () => {
    expect(
      getTableConfig(generationAttempts)
        .uniqueConstraints.map((constraint) => constraint.name)
        .sort(),
    ).toEqual([
      "uq_generation_attempts_id_workflow",
      "uq_generation_attempts_number",
    ]);
  });

  it("requires judgment before acceptance and a safe reason for failure", () => {
    expect(checkSql("generation_attempts_accepted_evaluation_check")).toContain(
      "evaluation",
    );
    expect(checkSql("generation_attempts_failure_check")).toContain(
      "error_code",
    );
    expect(checkSql("generation_attempts_error_code_check")).toContain(
      "'^[a-z][a-z0-9_]*$'",
    );
  });
});

describe("generation_fingerprints constraints", () => {
  const checkSql = (name: string): string =>
    constraintSql(generationFingerprints, name);

  it("keeps Zod and database fingerprint vocabularies aligned", () => {
    expect(
      allowedValues(checkSql("generation_fingerprints_subject_check")),
    ).toEqual([...FINGERPRINT_SUBJECTS].sort());
    expect(
      allowedValues(
        checkSql("generation_fingerprints_distance_function_check"),
      ),
    ).toEqual([...EMBEDDING_DISTANCE_FUNCTIONS].sort());
  });

  it("holds the vector to the space the row claims", () => {
    // §15.6: incompatible embedding spaces are never compared, so a row must
    // not be able to lie about its own dimensions.
    expect(checkSql("generation_fingerprints_dimensions_check")).toContain(
      "vector_dims(",
    );
  });

  it("is immutable and unique per attempt, subject, and space", () => {
    expect(checkSql("generation_fingerprints_immutable_check")).toContain(
      "updated_at",
    );
    expect(
      getTableConfig(generationFingerprints)
        .uniqueConstraints.map((constraint) => constraint.name)
        .sort(),
    ).toEqual([
      "uq_generation_fingerprints_id_attempt_expiry",
      "uq_generation_fingerprints_identity",
    ]);
  });
});

describe("generation novelty constraints", () => {
  it("keeps Zod and database reservation vocabularies aligned", () => {
    expect(
      allowedValues(
        constraintSql(
          generationNoveltyReservations,
          "generation_novelty_reservations_status_check",
        ),
      ),
    ).toEqual([...NOVELTY_RESERVATION_STATUSES].sort());
  });

  it("makes the active-cycle concept claim a unique row", () => {
    // §11 step 8: check-and-reserve is an INSERT that wins or collides, so
    // there is no check-then-insert window for two runs to fall through.
    expect(
      getTableConfig(generationNoveltyReservations)
        .uniqueConstraints.map((constraint) => constraint.name)
        .sort(),
    ).toEqual(["uq_generation_novelty_reservations_concept"]);
  });

  it("keeps Zod and database decision vocabularies aligned", () => {
    expect(
      allowedValues(
        constraintSql(
          generationNoveltyDecisions,
          "generation_novelty_decisions_stage_check",
        ),
      ),
    ).toEqual([...NOVELTY_DECISION_STAGES].sort());
    expect(
      allowedValues(
        constraintSql(
          generationNoveltyDecisions,
          "generation_novelty_decisions_outcome_check",
        ),
      ),
    ).toEqual([...NOVELTY_OUTCOMES].sort());
  });

  it("records one immutable decision per attempt and stage", () => {
    expect(
      constraintSql(
        generationNoveltyDecisions,
        "generation_novelty_decisions_immutable_check",
      ),
    ).toContain("updated_at");
    expect(
      getTableConfig(generationNoveltyDecisions)
        .uniqueConstraints.map((constraint) => constraint.name)
        .sort(),
    ).toEqual(["uq_generation_novelty_decisions_stage"]);
  });
});

describe("generation_outputs constraints", () => {
  const checkSql = (name: string): string =>
    constraintSql(generationOutputs, name);

  it("keeps Zod and database output vocabularies aligned", () => {
    expect(
      allowedValues(checkSql("generation_outputs_deliverable_kind_check")),
    ).toEqual([...GENERATION_DELIVERABLE_KINDS].sort());
    expect(
      allowedValues(checkSql("generation_outputs_retention_class_check")),
    ).toEqual([...ASSET_RETENTION_CLASSES].sort());
  });

  it("ties the content document to the deliverable kind column", () => {
    expect(checkSql("generation_outputs_content_kind_check")).toContain(
      "deliverableKind",
    );
  });

  it("records expiry intent on exactly the temporary outputs", () => {
    // Invariant 1 as one equality: temporary output knows when it lapses, and
    // permanence — Phase 4's explicit grant — clears the date.
    const sql = checkSql("generation_outputs_retention_expiry_check");

    expect(sql).toContain("'temporary'");
    expect(sql).toContain("expires_at");
  });

  it("declares version, attempt, response, and composite-target uniqueness by name", () => {
    expect(
      getTableConfig(generationOutputs)
        .uniqueConstraints.map((constraint) => constraint.name)
        .sort(),
    ).toEqual([
      "uq_generation_outputs_attempt",
      "uq_generation_outputs_id_attempt",
      "uq_generation_outputs_id_deliverable_kind",
      "uq_generation_outputs_id_workflow",
      "uq_generation_outputs_provider_response",
      "uq_generation_outputs_version",
    ]);
  });

  it("pairs permanence with a named promoter at a known time", () => {
    // Invariants 1 and 2 as two equalities: only Phase 4's explicit promotion
    // writes `permanent`, and it cannot do so anonymously.
    const promoted = checkSql("generation_outputs_promoted_check");

    expect(promoted).toContain("'permanent'");
    expect(promoted).toContain("promoted_at");
    expect(checkSql("generation_outputs_promoted_actor_check")).toContain(
      "promoted_by_user_id",
    );
  });

  it("holds a child's parent to its workflow's declared parent", () => {
    const lineage = getTableConfig(generationOutputs).foreignKeys.find(
      (key) => key.getName() === "fk_generation_outputs_workflow_parent",
    );

    expect(lineage).toBeDefined();
    expect(lineage?.reference().columns.map((column) => column.name)).toEqual([
      "generation_workflow_id",
      "parent_output_id",
    ]);
    expect(
      lineage?.reference().foreignColumns.map((column) => column.name),
    ).toEqual(["id", "parent_output_id"]);
  });
});

describe("generation_output_files constraints", () => {
  const checkSql = (name: string): string =>
    constraintSql(generationOutputFiles, name);

  it("keeps Zod and database file vocabularies aligned", () => {
    expect(
      allowedValues(checkSql("generation_output_files_kind_check")),
    ).toEqual([...GENERATION_OUTPUT_FILE_KINDS].sort());
    expect(
      allowedValues(checkSql("generation_output_files_content_type_check")),
    ).toEqual([...GENERATION_OUTPUT_FILE_CONTENT_TYPES].sort());
  });

  it("pins every file to its own workflow and output's generated prefix", () => {
    const sql = checkSql("generation_output_files_pathname_check");

    expect(sql).toContain("'^generated/'");
    expect(sql).toContain("generation_workflow_id");
    expect(sql).toContain("generation_output_id");
    expect(sql).toContain(String.raw`\.(jpg|png|webp)$`);
  });

  it("proves a file's workflow is its output's workflow through the composite key", () => {
    const [foreignKey, ...rest] = getTableConfig(
      generationOutputFiles,
    ).foreignKeys;

    expect(rest).toHaveLength(0);
    expect(foreignKey?.getName()).toBe("fk_generation_output_files_output");
    expect(foreignKey?.onDelete).toBe("restrict");
  });

  it("is immutable, with a checksum for storage reconciliation", () => {
    expect(checkSql("generation_output_files_immutable_check")).toContain(
      "updated_at",
    );
    expect(checkSql("generation_output_files_checksum_check")).toContain(
      "'^[0-9a-f]{64}$'",
    );
  });
});

describe("generation_output_file_write_intents constraints", () => {
  const checkSql = (name: string): string =>
    constraintSql(generationOutputFileWriteIntents, name);

  it("pins every possible write to its deterministic private pathname", () => {
    const sql = checkSql("generation_output_file_write_intents_pathname_check");

    expect(sql).toContain("'^generated/'");
    expect(sql).toContain("generation_workflow_id");
    expect(sql).toContain("generation_output_id");
    expect(sql).toContain(String.raw`\.(jpg|png|webp)$`);
  });

  it("proves the recorded attempt belongs to the recorded workflow", () => {
    const foreignKeyNames = getTableConfig(
      generationOutputFileWriteIntents,
    ).foreignKeys.map((foreignKey) => foreignKey.getName());

    expect(foreignKeyNames).toContain(
      "fk_generation_output_file_write_intents_attempt_workflow",
    );
    expect(foreignKeyNames).not.toContain(
      "fk_generation_output_file_write_intents_attempt_id",
    );
  });

  it("is immutable and carries exact reconciliation and expiry facts", () => {
    expect(
      checkSql("generation_output_file_write_intents_immutable_check"),
    ).toContain("updated_at");
    expect(
      checkSql("generation_output_file_write_intents_checksum_check"),
    ).toContain("'^[0-9a-f]{64}$'");
    expect(
      checkSql("generation_output_file_write_intents_expiry_check"),
    ).toContain("expires_at");
  });
});

describe("generation_exact_copy_hashes constraints", () => {
  const checkSql = (name: string): string =>
    constraintSql(generationExactCopyHashes, name);

  it("holds the hash to bounded lowercase hex — a signal, never content", () => {
    expect(checkSql("generation_exact_copy_hashes_value_check")).toContain(
      "'^[0-9a-f]{32,128}$'",
    );
  });

  it("stores one immutable hash per output per cohort", () => {
    expect(checkSql("generation_exact_copy_hashes_immutable_check")).toContain(
      "updated_at",
    );
    expect(
      getTableConfig(generationExactCopyHashes)
        .uniqueConstraints.map((constraint) => constraint.name)
        .sort(),
    ).toEqual(["uq_generation_exact_copy_hashes_owner"]);
  });

  it("stores no canonical content beside the hash", () => {
    const columns = getTableConfig(generationExactCopyHashes).columns.map(
      (column) => column.name,
    );

    expect(columns).not.toEqual(
      expect.arrayContaining([
        "canonical_content",
        "canonical_text",
        "content",
        "raw_content",
      ]),
    );
  });
});

describe("generation_provider_operations constraints", () => {
  const checkSql = (name: string): string =>
    constraintSql(generationProviderOperations, name);

  it("keeps Zod and database operation vocabularies aligned", () => {
    expect(
      allowedValues(checkSql("generation_provider_operations_kind_check")),
    ).toEqual([...GENERATION_PROVIDER_OPERATION_KINDS].sort());
    expect(
      allowedValues(checkSql("generation_provider_operations_status_check")),
    ).toEqual([...GENERATION_PROVIDER_OPERATION_STATUSES].sort());
  });

  it("makes the app-owned step operation identity unique", () => {
    // The constraint that bounds a billable provider effect to once per
    // logical step, however many replays race it.
    expect(
      getTableConfig(generationProviderOperations)
        .uniqueConstraints.map((constraint) => constraint.name)
        .sort(),
    ).toEqual(["uq_generation_provider_operations_operation_id"]);
  });

  it("holds the operation id to MR-01's deterministic format", () => {
    expect(
      checkSql("generation_provider_operations_operation_id_check"),
    ).toContain("workflow-step:v1:outbox:");
  });

  it("requires a success to name its response and usage, and a failure its reason", () => {
    const success = checkSql("generation_provider_operations_success_check");

    expect(success).toContain("provider_response_id");
    expect(success).toContain("usage");
    expect(checkSql("generation_provider_operations_failure_check")).toContain(
      "last_error_code",
    );
    expect(
      checkSql("generation_provider_operations_authority_hash_check"),
    ).toContain("execution_authority_hash");
  });
});

describe("approvals constraints", () => {
  const checkSql = (name: string): string => constraintSql(approvals, name);

  it("allows exactly the statuses app/schemas/approval.ts defines", () => {
    expect(allowedValues(checkSql("approvals_status_check"))).toEqual(
      [...APPROVAL_STATUSES].sort(),
    );
  });

  it("requires a decided row to name its decider and its time", () => {
    // §17 and §20: a decision is stored with who made it, or it is not a
    // decision. Two equalities, so no half-decision is representable.
    expect(checkSql("approvals_decided_check")).toContain("decided_at");
    expect(checkSql("approvals_decider_check")).toContain("decided_by_user_id");
  });

  it("requires a rejection to say why, and an open request to say nothing", () => {
    const feedback = checkSql("approvals_feedback_check");

    expect(feedback).toContain("'rejected'");
    expect(feedback).toContain("'requested'");
    expect(checkSql("approvals_feedback_blank_check")).toContain("btrim(");
  });

  it("holds one open request and one decision per output version", () => {
    const partials = getTableConfig(approvals)
      .indexes.filter((index) => index.config.unique)
      .map((index) => index.config.name)
      .sort();

    expect(partials).toEqual(["uq_approvals_decided", "uq_approvals_open"]);
    expect(
      getTableConfig(approvals)
        .uniqueConstraints.map((constraint) => constraint.name)
        .sort(),
    ).toEqual(["uq_approvals_id_output_status"]);
  });

  it("proves the approval's workflow is its output's workflow", () => {
    const composite = getTableConfig(approvals).foreignKeys.find(
      (key) => key.getName() === "fk_approvals_output_workflow",
    );

    expect(
      composite?.reference().foreignColumns.map((column) => column.name),
    ).toEqual(["id", "generation_workflow_id"]);
  });
});

describe("generation_concept_cooldowns constraints", () => {
  const checkSql = (name: string): string =>
    constraintSql(generationConceptCooldowns, name);

  it("allows exactly the outcomes app/schemas/creative-memory.ts defines", () => {
    expect(
      allowedValues(checkSql("generation_concept_cooldowns_outcome_check")),
    ).toEqual([...CONCEPT_OUTCOMES].sort());
  });

  it("never outlives the fingerprint that enforces it", () => {
    // Product brief §13, as a database rule rather than a sweep's promise.
    const bound = checkSql(
      "generation_concept_cooldowns_fingerprint_bound_check",
    );

    expect(bound).toContain("cooldown_until");
    expect(bound).toContain("fingerprint_expires_at");
    expect(checkSql("generation_concept_cooldowns_window_check")).toContain(
      "created_at",
    );
    expect(checkSql("generation_concept_cooldowns_immutable_check")).toContain(
      "updated_at",
    );
  });

  it("names its decision, its output's attempt, and its fingerprint through composite keys", () => {
    const keys = new Map(
      getTableConfig(generationConceptCooldowns).foreignKeys.map((key) => [
        key.getName(),
        key.reference().foreignColumns.map((column) => column.name),
      ]),
    );

    expect(keys.get("fk_generation_concept_cooldowns_approval")).toEqual([
      "id",
      "generation_output_id",
      "status",
    ]);
    expect(keys.get("fk_generation_concept_cooldowns_output_attempt")).toEqual([
      "id",
      "generation_attempt_id",
    ]);
    expect(keys.get("fk_generation_concept_cooldowns_fingerprint")).toEqual([
      "id",
      "generation_attempt_id",
      "expires_at",
    ]);
    expect(
      getTableConfig(generationConceptCooldowns)
        .uniqueConstraints.map((constraint) => constraint.name)
        .sort(),
    ).toEqual(["uq_generation_concept_cooldowns_approval"]);
  });
});

describe("generation_reuse_authorizations constraints", () => {
  const checkSql = (name: string): string =>
    constraintSql(generationReuseAuthorizations, name);

  it("binds one prior concept to one target run", () => {
    expect(
      getTableConfig(generationReuseAuthorizations)
        .uniqueConstraints.map((constraint) => constraint.name)
        .sort(),
    ).toEqual(["uq_generation_reuse_authorizations_target"]);
  });

  it("is spent by a named attempt inside the target run, or not at all", () => {
    expect(
      checkSql("generation_reuse_authorizations_consumed_check"),
    ).toContain("consumed_by_attempt_id");
    expect(checkSql("generation_reuse_authorizations_reason_check")).toContain(
      "btrim(",
    );

    const consumer = getTableConfig(
      generationReuseAuthorizations,
    ).foreignKeys.find(
      (key) =>
        key.getName() === "fk_generation_reuse_authorizations_consumed_attempt",
    );
    expect(
      consumer?.reference().foreignColumns.map((column) => column.name),
    ).toEqual(["id", "generation_workflow_id"]);
  });

  it("records the exact-copy decision as its own column", () => {
    // §13: bypassing exact-copy protection is a separate audited decision from
    // semantic reuse, so it is a separate fact rather than an inference.
    const columns = getTableConfig(generationReuseAuthorizations).columns.map(
      (column) => column.name,
    );

    expect(columns).toContain("permits_exact_copy");
  });
});

describe("exports constraints", () => {
  const checkSql = (name: string): string =>
    constraintSql(exportPackages, name);

  it("allows exactly the statuses app/schemas/export.ts defines", () => {
    expect(allowedValues(checkSql("exports_status_check"))).toEqual(
      [...EXPORT_STATUSES].sort(),
    );
  });

  it("pins every package to its own exports prefix", () => {
    const sql = checkSql("exports_pathname_check");

    expect(sql).toContain("^exports/");
    expect(sql).toContain("/package\\.");
    expect(
      getTableConfig(exportPackages)
        .uniqueConstraints.map((constraint) => constraint.name)
        .sort(),
    ).toEqual(["uq_exports_pathname"]);
  });

  it("requires a ready package to be verified, and a failure to say why", () => {
    const ready = checkSql("exports_ready_check");

    expect(ready).toContain("ready_at");
    expect(ready).toContain("checksum_sha256");
    expect(ready).toContain("size_in_bytes");
    expect(checkSql("exports_ready_facts_check")).toContain("'ready'");
    expect(checkSql("exports_failure_check")).toContain("error_code");
    expect(checkSql("exports_checksum_check")).toContain("'^[0-9a-f]{64}$'");
  });

  it("is temporary from birth, with an expiry after its creation", () => {
    const expiry = checkSql("exports_expiry_check");

    expect(expiry).toContain("expires_at");
    expect(expiry).toContain("created_at");
    expect(
      getTableConfig(exportPackages).columns.find(
        (column) => column.name === "expires_at",
      )?.notNull,
    ).toBe(true);
  });

  it("proves the export's workflow is its output's workflow", () => {
    const composite = getTableConfig(exportPackages).foreignKeys.find(
      (key) => key.getName() === "fk_exports_output_workflow",
    );

    expect(
      composite?.reference().foreignColumns.map((column) => column.name),
    ).toEqual(["id", "generation_workflow_id"]);
  });
});

describe("promoted asset origin constraints", () => {
  const checkSql = (name: string): string => constraintSql(assets, name);

  it("ties a generated file to its generated output, and both to Library material", () => {
    expect(checkSql("assets_generated_origin_check")).toContain(
      "generated_from_output_id",
    );
    expect(checkSql("assets_generated_origin_purpose_check")).toContain(
      "'library_reference'",
    );
  });

  it("makes one generated file at most one Library asset", () => {
    expect(
      getTableConfig(assets)
        .uniqueConstraints.map((constraint) => constraint.name)
        .sort(),
    ).toEqual(["uq_assets_generated_from_output_file_id"]);

    const origin = getTableConfig(assets).foreignKeys.find(
      (key) => key.getName() === "fk_assets_generated_from_output_file",
    );
    expect(
      origin?.reference().foreignColumns.map((column) => column.name),
    ).toEqual(["id", "generation_output_id"]);
  });
});
