CREATE TABLE "audiences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"status" text DEFAULT 'active' NOT NULL,
	"retired_at" timestamp with time zone,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_audiences_name" UNIQUE("name"),
	CONSTRAINT "audiences_name_check" CHECK (btrim("audiences"."name") <> ''),
	CONSTRAINT "audiences_description_check" CHECK ("audiences"."description" IS NULL OR btrim("audiences"."description") <> ''),
	CONSTRAINT "audiences_status_check" CHECK ("audiences"."status" IN ('active', 'retired')),
	CONSTRAINT "audiences_retired_check" CHECK (("audiences"."status" = 'retired') = ("audiences"."retired_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "brand_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"rule_text" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"retired_at" timestamp with time zone,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brand_rules_title_check" CHECK (btrim("brand_rules"."title") <> ''),
	CONSTRAINT "brand_rules_rule_text_check" CHECK (btrim("brand_rules"."rule_text") <> ''),
	CONSTRAINT "brand_rules_status_check" CHECK ("brand_rules"."status" IN ('active', 'retired')),
	CONSTRAINT "brand_rules_retired_check" CHECK (("brand_rules"."status" = 'retired') = ("brand_rules"."retired_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "claim_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid,
	"kind" text NOT NULL,
	"claim_text" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"retired_at" timestamp with time zone,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "claim_rules_kind_check" CHECK ("claim_rules"."kind" IN ('required', 'prohibited')),
	CONSTRAINT "claim_rules_claim_text_check" CHECK (btrim("claim_rules"."claim_text") <> ''),
	CONSTRAINT "claim_rules_status_check" CHECK ("claim_rules"."status" IN ('active', 'retired')),
	CONSTRAINT "claim_rules_retired_check" CHECK (("claim_rules"."status" = 'retired') = ("claim_rules"."retired_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "exact_copy_cohorts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"canonicalizer_version" text NOT NULL,
	"hash_algorithm_version" text NOT NULL,
	"key_version" text NOT NULL,
	"status" text DEFAULT 'current' NOT NULL,
	"retired_at" timestamp with time zone,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_exact_copy_cohorts_identity" UNIQUE("canonicalizer_version","hash_algorithm_version","key_version"),
	CONSTRAINT "exact_copy_cohorts_versions_check" CHECK ("exact_copy_cohorts"."canonicalizer_version" ~ '^[a-z0-9][a-z0-9._-]*$' AND "exact_copy_cohorts"."hash_algorithm_version" ~ '^[a-z0-9][a-z0-9._-]*$' AND "exact_copy_cohorts"."key_version" ~ '^[a-z0-9][a-z0-9._-]*$'),
	CONSTRAINT "exact_copy_cohorts_status_check" CHECK ("exact_copy_cohorts"."status" IN ('current', 'superseded', 'retired')),
	CONSTRAINT "exact_copy_cohorts_retired_check" CHECK (("exact_copy_cohorts"."status" = 'retired') = ("exact_copy_cohorts"."retired_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "funnels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"destination" text NOT NULL,
	"description" text,
	"status" text DEFAULT 'active' NOT NULL,
	"retired_at" timestamp with time zone,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_funnels_name" UNIQUE("name"),
	CONSTRAINT "funnels_name_check" CHECK (btrim("funnels"."name") <> ''),
	CONSTRAINT "funnels_destination_check" CHECK (btrim("funnels"."destination") <> ''),
	CONSTRAINT "funnels_description_check" CHECK ("funnels"."description" IS NULL OR btrim("funnels"."description") <> ''),
	CONSTRAINT "funnels_status_check" CHECK ("funnels"."status" IN ('active', 'retired')),
	CONSTRAINT "funnels_retired_check" CHECK (("funnels"."status" = 'retired') = ("funnels"."retired_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "generation_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"generation_workflow_id" uuid NOT NULL,
	"attempt_number" integer NOT NULL,
	"parent_attempt_id" uuid,
	"status" text DEFAULT 'proposed' NOT NULL,
	"candidate_direction" jsonb NOT NULL,
	"evaluation" jsonb,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_generation_attempts_number" UNIQUE("generation_workflow_id","attempt_number"),
	CONSTRAINT "generation_attempts_number_check" CHECK ("generation_attempts"."attempt_number" > 0),
	CONSTRAINT "generation_attempts_status_check" CHECK ("generation_attempts"."status" IN ('proposed', 'reserved', 'generating', 'evaluating', 'accepted', 'rejected', 'failed')),
	CONSTRAINT "generation_attempts_not_self_parent_check" CHECK ("generation_attempts"."parent_attempt_id" IS NULL OR "generation_attempts"."parent_attempt_id" <> "generation_attempts"."id"),
	CONSTRAINT "generation_attempts_accepted_evaluation_check" CHECK ("generation_attempts"."status" <> 'accepted' OR "generation_attempts"."evaluation" IS NOT NULL),
	CONSTRAINT "generation_attempts_failure_check" CHECK (("generation_attempts"."status" = 'failed') = ("generation_attempts"."error_code" IS NOT NULL)),
	CONSTRAINT "generation_attempts_error_code_check" CHECK ("generation_attempts"."error_code" IS NULL OR "generation_attempts"."error_code" ~ '^[a-z][a-z0-9_]*$')
);
--> statement-breakpoint
CREATE TABLE "generation_exact_copy_hashes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"exact_copy_cohort_id" uuid NOT NULL,
	"generation_output_id" uuid NOT NULL,
	"hash_value" text NOT NULL,
	"generation_policy_id" uuid NOT NULL,
	"protected_until" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_generation_exact_copy_hashes_owner" UNIQUE("exact_copy_cohort_id","generation_output_id"),
	CONSTRAINT "generation_exact_copy_hashes_value_check" CHECK ("generation_exact_copy_hashes"."hash_value" ~ '^[0-9a-f]{32,128}$'),
	CONSTRAINT "generation_exact_copy_hashes_immutable_check" CHECK ("generation_exact_copy_hashes"."updated_at" = "generation_exact_copy_hashes"."created_at")
);
--> statement-breakpoint
CREATE TABLE "generation_fingerprints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"generation_workflow_id" uuid NOT NULL,
	"generation_attempt_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"embedding" vector NOT NULL,
	"embedding_model" text NOT NULL,
	"embedding_dimensions" integer NOT NULL,
	"distance_function" text NOT NULL,
	"fingerprint_schema_version" text NOT NULL,
	"generation_policy_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_generation_fingerprints_identity" UNIQUE("generation_attempt_id","subject","embedding_model","embedding_dimensions","distance_function","fingerprint_schema_version"),
	CONSTRAINT "generation_fingerprints_subject_check" CHECK ("generation_fingerprints"."subject" IN ('candidate_direction', 'output')),
	CONSTRAINT "generation_fingerprints_model_check" CHECK (btrim("generation_fingerprints"."embedding_model") <> ''),
	CONSTRAINT "generation_fingerprints_dimensions_range_check" CHECK ("generation_fingerprints"."embedding_dimensions" > 0 AND "generation_fingerprints"."embedding_dimensions" <= 16000),
	CONSTRAINT "generation_fingerprints_dimensions_check" CHECK (vector_dims("generation_fingerprints"."embedding") = "generation_fingerprints"."embedding_dimensions"),
	CONSTRAINT "generation_fingerprints_distance_function_check" CHECK ("generation_fingerprints"."distance_function" IN ('cosine', 'l2', 'inner_product')),
	CONSTRAINT "generation_fingerprints_schema_version_check" CHECK ("generation_fingerprints"."fingerprint_schema_version" ~ '^[a-z0-9][a-z0-9._-]*$'),
	CONSTRAINT "generation_fingerprints_immutable_check" CHECK ("generation_fingerprints"."updated_at" = "generation_fingerprints"."created_at")
);
--> statement-breakpoint
CREATE TABLE "generation_novelty_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"generation_workflow_id" uuid NOT NULL,
	"generation_attempt_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"outcome" text NOT NULL,
	"generation_policy_id" uuid NOT NULL,
	"novelty_reservation_id" uuid,
	"evidence" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_generation_novelty_decisions_stage" UNIQUE("generation_attempt_id","stage"),
	CONSTRAINT "generation_novelty_decisions_stage_check" CHECK ("generation_novelty_decisions"."stage" IN ('candidate_direction', 'output')),
	CONSTRAINT "generation_novelty_decisions_outcome_check" CHECK ("generation_novelty_decisions"."outcome" IN ('novel', 'similar_with_disclosure', 'authorized_reuse', 'no_acceptable_candidate', 'failed_unknown')),
	CONSTRAINT "generation_novelty_decisions_immutable_check" CHECK ("generation_novelty_decisions"."updated_at" = "generation_novelty_decisions"."created_at")
);
--> statement-breakpoint
CREATE TABLE "generation_novelty_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"generation_workflow_id" uuid NOT NULL,
	"generation_attempt_id" uuid NOT NULL,
	"concept_key" text NOT NULL,
	"generation_fingerprint_id" uuid,
	"status" text DEFAULT 'reserved' NOT NULL,
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_generation_novelty_reservations_concept" UNIQUE("generation_workflow_id","concept_key"),
	CONSTRAINT "generation_novelty_reservations_concept_key_check" CHECK (btrim("generation_novelty_reservations"."concept_key") <> ''),
	CONSTRAINT "generation_novelty_reservations_status_check" CHECK ("generation_novelty_reservations"."status" IN ('reserved', 'released')),
	CONSTRAINT "generation_novelty_reservations_released_check" CHECK (("generation_novelty_reservations"."status" = 'released') = ("generation_novelty_reservations"."released_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "generation_output_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"generation_output_id" uuid NOT NULL,
	"generation_workflow_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"item_index" integer,
	"pathname" text NOT NULL,
	"content_type" text NOT NULL,
	"pixel_width" integer NOT NULL,
	"pixel_height" integer NOT NULL,
	"size_in_bytes" bigint NOT NULL,
	"checksum_sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_generation_output_files_pathname" UNIQUE("pathname"),
	CONSTRAINT "generation_output_files_kind_check" CHECK ("generation_output_files"."kind" IN ('image')),
	CONSTRAINT "generation_output_files_item_index_check" CHECK ("generation_output_files"."item_index" IS NULL OR "generation_output_files"."item_index" >= 0),
	CONSTRAINT "generation_output_files_pathname_check" CHECK ("generation_output_files"."pathname" ~ ('^generated/' || "generation_output_files"."generation_workflow_id" || '/' || "generation_output_files"."generation_output_id" || '/' || "generation_output_files"."id" || '\.(jpg|png|webp)$')),
	CONSTRAINT "generation_output_files_content_type_check" CHECK ("generation_output_files"."content_type" IN ('image/jpeg', 'image/png', 'image/webp')),
	CONSTRAINT "generation_output_files_dimensions_check" CHECK ("generation_output_files"."pixel_width" > 0 AND "generation_output_files"."pixel_height" > 0),
	CONSTRAINT "generation_output_files_size_check" CHECK ("generation_output_files"."size_in_bytes" > 0),
	CONSTRAINT "generation_output_files_checksum_check" CHECK ("generation_output_files"."checksum_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "generation_output_files_immutable_check" CHECK ("generation_output_files"."updated_at" = "generation_output_files"."created_at")
);
--> statement-breakpoint
CREATE TABLE "generation_outputs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"generation_workflow_id" uuid NOT NULL,
	"generation_attempt_id" uuid NOT NULL,
	"version_number" integer NOT NULL,
	"parent_output_id" uuid,
	"deliverable_kind" text NOT NULL,
	"content" jsonb NOT NULL,
	"prompt_version_id" uuid NOT NULL,
	"model_route_version_id" uuid NOT NULL,
	"provider_response_id" text NOT NULL,
	"usage" jsonb NOT NULL,
	"retention_class" text DEFAULT 'temporary' NOT NULL,
	"expires_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_generation_outputs_version" UNIQUE("generation_workflow_id","version_number"),
	CONSTRAINT "uq_generation_outputs_attempt" UNIQUE("generation_attempt_id"),
	CONSTRAINT "uq_generation_outputs_provider_response" UNIQUE("provider_response_id"),
	CONSTRAINT "uq_generation_outputs_id_workflow" UNIQUE("id","generation_workflow_id"),
	CONSTRAINT "generation_outputs_version_number_check" CHECK ("generation_outputs"."version_number" > 0),
	CONSTRAINT "generation_outputs_not_self_parent_check" CHECK ("generation_outputs"."parent_output_id" IS NULL OR "generation_outputs"."parent_output_id" <> "generation_outputs"."id"),
	CONSTRAINT "generation_outputs_deliverable_kind_check" CHECK ("generation_outputs"."deliverable_kind" IN ('advertorial', 'creator_brief', 'tof_ad', 'bof_ad')),
	CONSTRAINT "generation_outputs_content_kind_check" CHECK ("generation_outputs"."content"->>'deliverableKind' = "generation_outputs"."deliverable_kind"),
	CONSTRAINT "generation_outputs_provider_response_check" CHECK (btrim("generation_outputs"."provider_response_id") <> ''),
	CONSTRAINT "generation_outputs_retention_class_check" CHECK ("generation_outputs"."retention_class" IN ('temporary', 'permanent')),
	CONSTRAINT "generation_outputs_retention_expiry_check" CHECK (("generation_outputs"."retention_class" = 'temporary') = ("generation_outputs"."expires_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "generation_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version_label" text NOT NULL,
	"config" jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"retired_at" timestamp with time zone,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_generation_policies_version_label" UNIQUE("version_label"),
	CONSTRAINT "generation_policies_version_label_check" CHECK ("generation_policies"."version_label" ~ '^[a-z0-9][a-z0-9._-]*$'),
	CONSTRAINT "generation_policies_status_check" CHECK ("generation_policies"."status" IN ('draft', 'active', 'retired')),
	CONSTRAINT "generation_policies_retired_check" CHECK (("generation_policies"."status" = 'retired') = ("generation_policies"."retired_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "generation_provider_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"generation_workflow_id" uuid NOT NULL,
	"generation_attempt_id" uuid,
	"operation_id" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"model_route_version_id" uuid NOT NULL,
	"provider_response_id" text,
	"usage" jsonb,
	"last_error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_generation_provider_operations_operation_id" UNIQUE("operation_id"),
	CONSTRAINT "generation_provider_operations_operation_id_check" CHECK ("generation_provider_operations"."operation_id" ~* '^workflow-step:v1:outbox:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:[^:]+$'),
	CONSTRAINT "generation_provider_operations_kind_check" CHECK ("generation_provider_operations"."kind" IN ('text_generation', 'image_generation', 'embedding', 'judge')),
	CONSTRAINT "generation_provider_operations_status_check" CHECK ("generation_provider_operations"."status" IN ('pending', 'succeeded', 'failed')),
	CONSTRAINT "generation_provider_operations_success_check" CHECK ("generation_provider_operations"."status" <> 'succeeded' OR ("generation_provider_operations"."provider_response_id" IS NOT NULL AND "generation_provider_operations"."usage" IS NOT NULL)),
	CONSTRAINT "generation_provider_operations_response_check" CHECK ("generation_provider_operations"."provider_response_id" IS NULL OR btrim("generation_provider_operations"."provider_response_id") <> ''),
	CONSTRAINT "generation_provider_operations_failure_check" CHECK (("generation_provider_operations"."status" = 'failed') = ("generation_provider_operations"."last_error_code" IS NOT NULL)),
	CONSTRAINT "generation_provider_operations_error_code_check" CHECK ("generation_provider_operations"."last_error_code" IS NULL OR "generation_provider_operations"."last_error_code" ~ '^[a-z][a-z0-9_]*$')
);
--> statement-breakpoint
CREATE TABLE "generation_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"generation_workflow_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"purpose" text NOT NULL,
	"selection_method" text DEFAULT 'exact' NOT NULL,
	"asset_id" uuid,
	"asset_checksum_sha256" text,
	"pasted_text" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "generation_sources_kind_check" CHECK ("generation_sources"."kind" IN ('library_reference', 'workflow_input', 'pasted_text')),
	CONSTRAINT "generation_sources_purpose_check" CHECK ("generation_sources"."purpose" IN ('benchmark_reference', 'product_visual', 'brand_asset', 'supporting_material')),
	CONSTRAINT "generation_sources_selection_method_check" CHECK ("generation_sources"."selection_method" IN ('exact', 'semantic_search')),
	CONSTRAINT "generation_sources_asset_check" CHECK (("generation_sources"."kind" IN ('library_reference', 'workflow_input')) = ("generation_sources"."asset_id" IS NOT NULL)),
	CONSTRAINT "generation_sources_checksum_pair_check" CHECK (("generation_sources"."asset_id" IS NULL) = ("generation_sources"."asset_checksum_sha256" IS NULL)),
	CONSTRAINT "generation_sources_checksum_check" CHECK ("generation_sources"."asset_checksum_sha256" IS NULL OR "generation_sources"."asset_checksum_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "generation_sources_pasted_text_check" CHECK ((("generation_sources"."kind" = 'pasted_text') = ("generation_sources"."pasted_text" IS NOT NULL)) AND ("generation_sources"."pasted_text" IS NULL OR btrim("generation_sources"."pasted_text") <> '')),
	CONSTRAINT "generation_sources_semantic_library_check" CHECK ("generation_sources"."selection_method" = 'exact' OR "generation_sources"."kind" = 'library_reference')
);
--> statement-breakpoint
CREATE TABLE "generation_workflows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"deliverable_kind" text NOT NULL,
	"product_id" uuid NOT NULL,
	"audience_id" uuid NOT NULL,
	"funnel_id" uuid NOT NULL,
	"brief_context" jsonb NOT NULL,
	"creator_brief_deadline_at" timestamp with time zone,
	"launch_outbox_event_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"execution_binding_kind" text DEFAULT 'unassigned' NOT NULL,
	"sdk_run_id" text,
	"cancel_requested_at" timestamp with time zone,
	"cancel_requested_by_user_id" uuid,
	"failure_code" text,
	"terminal_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_generation_workflows_launch_event" UNIQUE("launch_outbox_event_id"),
	CONSTRAINT "generation_workflows_deliverable_kind_check" CHECK ("generation_workflows"."deliverable_kind" IN ('advertorial', 'creator_brief', 'tof_ad', 'bof_ad')),
	CONSTRAINT "generation_workflows_brief_kind_check" CHECK ("generation_workflows"."brief_context"->>'deliverableKind' = "generation_workflows"."deliverable_kind"),
	CONSTRAINT "generation_workflows_deadline_check" CHECK (("generation_workflows"."deliverable_kind" = 'creator_brief') = ("generation_workflows"."creator_brief_deadline_at" IS NOT NULL)),
	CONSTRAINT "generation_workflows_status_check" CHECK ("generation_workflows"."status" IN ('queued', 'running', 'cancel-requested', 'completed', 'failed', 'cancelled')),
	CONSTRAINT "generation_workflows_execution_binding_check" CHECK ("generation_workflows"."execution_binding_kind" IN ('unassigned', 'acknowledged', 'owned')),
	CONSTRAINT "generation_workflows_sdk_run_id_check" CHECK ((("generation_workflows"."execution_binding_kind" = 'unassigned') = ("generation_workflows"."sdk_run_id" IS NULL)) AND ("generation_workflows"."sdk_run_id" IS NULL OR ("generation_workflows"."sdk_run_id" <> '' AND "generation_workflows"."sdk_run_id" = btrim("generation_workflows"."sdk_run_id")))),
	CONSTRAINT "generation_workflows_launch_state_check" CHECK (("generation_workflows"."status" = 'queued' AND "generation_workflows"."execution_binding_kind" IN ('unassigned', 'acknowledged')) OR ("generation_workflows"."status" IN ('running', 'completed', 'failed') AND "generation_workflows"."execution_binding_kind" = 'owned') OR "generation_workflows"."status" IN ('cancel-requested', 'cancelled')),
	CONSTRAINT "generation_workflows_cancel_state_check" CHECK (("generation_workflows"."cancel_requested_at" IS NOT NULL) = ("generation_workflows"."status" IN ('cancel-requested', 'cancelled'))),
	CONSTRAINT "generation_workflows_cancel_actor_check" CHECK ("generation_workflows"."cancel_requested_by_user_id" IS NULL OR "generation_workflows"."cancel_requested_at" IS NOT NULL),
	CONSTRAINT "generation_workflows_failure_check" CHECK (("generation_workflows"."status" = 'failed') = ("generation_workflows"."failure_code" IS NOT NULL)),
	CONSTRAINT "generation_workflows_failure_code_check" CHECK ("generation_workflows"."failure_code" IS NULL OR "generation_workflows"."failure_code" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "generation_workflows_terminal_check" CHECK (("generation_workflows"."status" IN ('completed', 'failed', 'cancelled')) = ("generation_workflows"."terminal_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "model_route_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"model_route_id" uuid NOT NULL,
	"version_label" text NOT NULL,
	"model" text NOT NULL,
	"parameters" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"retired_at" timestamp with time zone,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_model_route_versions_identity" UNIQUE("model_route_id","version_label"),
	CONSTRAINT "model_route_versions_version_label_check" CHECK ("model_route_versions"."version_label" ~ '^[a-z0-9][a-z0-9._-]*$'),
	CONSTRAINT "model_route_versions_model_check" CHECK (btrim("model_route_versions"."model") <> ''),
	CONSTRAINT "model_route_versions_status_check" CHECK ("model_route_versions"."status" IN ('draft', 'active', 'retired')),
	CONSTRAINT "model_route_versions_retired_check" CHECK (("model_route_versions"."status" = 'retired') = ("model_route_versions"."retired_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "model_routes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"route_key" text NOT NULL,
	"description" text,
	"status" text DEFAULT 'active' NOT NULL,
	"retired_at" timestamp with time zone,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_model_routes_route_key" UNIQUE("route_key"),
	CONSTRAINT "model_routes_route_key_check" CHECK ("model_routes"."route_key" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "model_routes_description_check" CHECK ("model_routes"."description" IS NULL OR btrim("model_routes"."description") <> ''),
	CONSTRAINT "model_routes_status_check" CHECK ("model_routes"."status" IN ('active', 'retired')),
	CONSTRAINT "model_routes_retired_check" CHECK (("model_routes"."status" = 'retired') = ("model_routes"."retired_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"status" text DEFAULT 'active' NOT NULL,
	"retired_at" timestamp with time zone,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_products_name" UNIQUE("name"),
	CONSTRAINT "products_name_check" CHECK (btrim("products"."name") <> ''),
	CONSTRAINT "products_description_check" CHECK ("products"."description" IS NULL OR btrim("products"."description") <> ''),
	CONSTRAINT "products_status_check" CHECK ("products"."status" IN ('active', 'retired')),
	CONSTRAINT "products_retired_check" CHECK (("products"."status" = 'retired') = ("products"."retired_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "prompt_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"deliverable_kind" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"retired_at" timestamp with time zone,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_prompt_templates_kind_name" UNIQUE("deliverable_kind","name"),
	CONSTRAINT "prompt_templates_deliverable_kind_check" CHECK ("prompt_templates"."deliverable_kind" IN ('advertorial', 'creator_brief', 'tof_ad', 'bof_ad')),
	CONSTRAINT "prompt_templates_name_check" CHECK (btrim("prompt_templates"."name") <> ''),
	CONSTRAINT "prompt_templates_status_check" CHECK ("prompt_templates"."status" IN ('active', 'retired')),
	CONSTRAINT "prompt_templates_retired_check" CHECK (("prompt_templates"."status" = 'retired') = ("prompt_templates"."retired_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "prompt_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"prompt_template_id" uuid NOT NULL,
	"version_label" text NOT NULL,
	"content" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"retired_at" timestamp with time zone,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_prompt_versions_identity" UNIQUE("prompt_template_id","version_label"),
	CONSTRAINT "prompt_versions_version_label_check" CHECK ("prompt_versions"."version_label" ~ '^[a-z0-9][a-z0-9._-]*$'),
	CONSTRAINT "prompt_versions_content_check" CHECK (btrim("prompt_versions"."content") <> ''),
	CONSTRAINT "prompt_versions_status_check" CHECK ("prompt_versions"."status" IN ('draft', 'active', 'retired')),
	CONSTRAINT "prompt_versions_retired_check" CHECK (("prompt_versions"."status" = 'retired') = ("prompt_versions"."retired_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "assets" DROP CONSTRAINT "assets_purpose_check";--> statement-breakpoint
ALTER TABLE "audiences" ADD CONSTRAINT "fk_audiences_created_by_user_id" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_rules" ADD CONSTRAINT "fk_brand_rules_created_by_user_id" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_rules" ADD CONSTRAINT "fk_claim_rules_product_id" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_rules" ADD CONSTRAINT "fk_claim_rules_created_by_user_id" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exact_copy_cohorts" ADD CONSTRAINT "fk_exact_copy_cohorts_created_by_user_id" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funnels" ADD CONSTRAINT "fk_funnels_created_by_user_id" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_attempts" ADD CONSTRAINT "fk_generation_attempts_generation_workflow_id" FOREIGN KEY ("generation_workflow_id") REFERENCES "public"."generation_workflows"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_attempts" ADD CONSTRAINT "fk_generation_attempts_parent_attempt_id" FOREIGN KEY ("parent_attempt_id") REFERENCES "public"."generation_attempts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_exact_copy_hashes" ADD CONSTRAINT "fk_generation_exact_copy_hashes_exact_copy_cohort_id" FOREIGN KEY ("exact_copy_cohort_id") REFERENCES "public"."exact_copy_cohorts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_exact_copy_hashes" ADD CONSTRAINT "fk_generation_exact_copy_hashes_generation_output_id" FOREIGN KEY ("generation_output_id") REFERENCES "public"."generation_outputs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_exact_copy_hashes" ADD CONSTRAINT "fk_generation_exact_copy_hashes_generation_policy_id" FOREIGN KEY ("generation_policy_id") REFERENCES "public"."generation_policies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_fingerprints" ADD CONSTRAINT "fk_generation_fingerprints_generation_workflow_id" FOREIGN KEY ("generation_workflow_id") REFERENCES "public"."generation_workflows"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_fingerprints" ADD CONSTRAINT "fk_generation_fingerprints_generation_attempt_id" FOREIGN KEY ("generation_attempt_id") REFERENCES "public"."generation_attempts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_fingerprints" ADD CONSTRAINT "fk_generation_fingerprints_generation_policy_id" FOREIGN KEY ("generation_policy_id") REFERENCES "public"."generation_policies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_novelty_decisions" ADD CONSTRAINT "fk_generation_novelty_decisions_generation_workflow_id" FOREIGN KEY ("generation_workflow_id") REFERENCES "public"."generation_workflows"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_novelty_decisions" ADD CONSTRAINT "fk_generation_novelty_decisions_generation_attempt_id" FOREIGN KEY ("generation_attempt_id") REFERENCES "public"."generation_attempts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_novelty_decisions" ADD CONSTRAINT "fk_generation_novelty_decisions_generation_policy_id" FOREIGN KEY ("generation_policy_id") REFERENCES "public"."generation_policies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_novelty_decisions" ADD CONSTRAINT "fk_generation_novelty_decisions_novelty_reservation_id" FOREIGN KEY ("novelty_reservation_id") REFERENCES "public"."generation_novelty_reservations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_novelty_reservations" ADD CONSTRAINT "fk_generation_novelty_reservations_generation_workflow_id" FOREIGN KEY ("generation_workflow_id") REFERENCES "public"."generation_workflows"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_novelty_reservations" ADD CONSTRAINT "fk_generation_novelty_reservations_generation_attempt_id" FOREIGN KEY ("generation_attempt_id") REFERENCES "public"."generation_attempts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_novelty_reservations" ADD CONSTRAINT "fk_generation_novelty_reservations_generation_fingerprint_id" FOREIGN KEY ("generation_fingerprint_id") REFERENCES "public"."generation_fingerprints"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_output_files" ADD CONSTRAINT "fk_generation_output_files_output" FOREIGN KEY ("generation_output_id","generation_workflow_id") REFERENCES "public"."generation_outputs"("id","generation_workflow_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_outputs" ADD CONSTRAINT "fk_generation_outputs_generation_workflow_id" FOREIGN KEY ("generation_workflow_id") REFERENCES "public"."generation_workflows"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_outputs" ADD CONSTRAINT "fk_generation_outputs_generation_attempt_id" FOREIGN KEY ("generation_attempt_id") REFERENCES "public"."generation_attempts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_outputs" ADD CONSTRAINT "fk_generation_outputs_parent_output_id" FOREIGN KEY ("parent_output_id") REFERENCES "public"."generation_outputs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_outputs" ADD CONSTRAINT "fk_generation_outputs_prompt_version_id" FOREIGN KEY ("prompt_version_id") REFERENCES "public"."prompt_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_outputs" ADD CONSTRAINT "fk_generation_outputs_model_route_version_id" FOREIGN KEY ("model_route_version_id") REFERENCES "public"."model_route_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_policies" ADD CONSTRAINT "fk_generation_policies_created_by_user_id" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_provider_operations" ADD CONSTRAINT "fk_generation_provider_operations_generation_workflow_id" FOREIGN KEY ("generation_workflow_id") REFERENCES "public"."generation_workflows"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_provider_operations" ADD CONSTRAINT "fk_generation_provider_operations_generation_attempt_id" FOREIGN KEY ("generation_attempt_id") REFERENCES "public"."generation_attempts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_provider_operations" ADD CONSTRAINT "fk_generation_provider_operations_model_route_version_id" FOREIGN KEY ("model_route_version_id") REFERENCES "public"."model_route_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_sources" ADD CONSTRAINT "fk_generation_sources_generation_workflow_id" FOREIGN KEY ("generation_workflow_id") REFERENCES "public"."generation_workflows"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_sources" ADD CONSTRAINT "fk_generation_sources_asset_id" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_workflows" ADD CONSTRAINT "fk_generation_workflows_created_by_user_id" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_workflows" ADD CONSTRAINT "fk_generation_workflows_product_id" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_workflows" ADD CONSTRAINT "fk_generation_workflows_audience_id" FOREIGN KEY ("audience_id") REFERENCES "public"."audiences"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_workflows" ADD CONSTRAINT "fk_generation_workflows_funnel_id" FOREIGN KEY ("funnel_id") REFERENCES "public"."funnels"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_workflows" ADD CONSTRAINT "fk_generation_workflows_cancel_requested_by_user_id" FOREIGN KEY ("cancel_requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_route_versions" ADD CONSTRAINT "fk_model_route_versions_model_route_id" FOREIGN KEY ("model_route_id") REFERENCES "public"."model_routes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_route_versions" ADD CONSTRAINT "fk_model_route_versions_created_by_user_id" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_routes" ADD CONSTRAINT "fk_model_routes_created_by_user_id" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "fk_products_created_by_user_id" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_templates" ADD CONSTRAINT "fk_prompt_templates_created_by_user_id" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_versions" ADD CONSTRAINT "fk_prompt_versions_prompt_template_id" FOREIGN KEY ("prompt_template_id") REFERENCES "public"."prompt_templates"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_versions" ADD CONSTRAINT "fk_prompt_versions_created_by_user_id" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_audiences_created_by" ON "audiences" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "idx_brand_rules_created_by" ON "brand_rules" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "idx_claim_rules_product" ON "claim_rules" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "idx_claim_rules_created_by" ON "claim_rules" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_exact_copy_cohorts_current" ON "exact_copy_cohorts" USING btree ("status") WHERE "exact_copy_cohorts"."status" = 'current';--> statement-breakpoint
CREATE INDEX "idx_exact_copy_cohorts_created_by" ON "exact_copy_cohorts" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "idx_funnels_created_by" ON "funnels" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "idx_generation_attempts_workflow" ON "generation_attempts" USING btree ("generation_workflow_id");--> statement-breakpoint
CREATE INDEX "idx_generation_attempts_parent" ON "generation_attempts" USING btree ("parent_attempt_id");--> statement-breakpoint
CREATE INDEX "idx_generation_exact_copy_hashes_equality" ON "generation_exact_copy_hashes" USING btree ("exact_copy_cohort_id","hash_value");--> statement-breakpoint
CREATE INDEX "idx_generation_exact_copy_hashes_output" ON "generation_exact_copy_hashes" USING btree ("generation_output_id");--> statement-breakpoint
CREATE INDEX "idx_generation_exact_copy_hashes_expiry" ON "generation_exact_copy_hashes" USING btree ("protected_until");--> statement-breakpoint
CREATE INDEX "idx_generation_fingerprints_workflow" ON "generation_fingerprints" USING btree ("generation_workflow_id","subject");--> statement-breakpoint
CREATE INDEX "idx_generation_fingerprints_space" ON "generation_fingerprints" USING btree ("embedding_model","embedding_dimensions","distance_function","fingerprint_schema_version","expires_at");--> statement-breakpoint
CREATE INDEX "idx_generation_novelty_decisions_workflow" ON "generation_novelty_decisions" USING btree ("generation_workflow_id");--> statement-breakpoint
CREATE INDEX "idx_generation_novelty_decisions_reservation" ON "generation_novelty_decisions" USING btree ("novelty_reservation_id");--> statement-breakpoint
CREATE INDEX "idx_generation_novelty_reservations_attempt" ON "generation_novelty_reservations" USING btree ("generation_attempt_id");--> statement-breakpoint
CREATE INDEX "idx_generation_novelty_reservations_fingerprint" ON "generation_novelty_reservations" USING btree ("generation_fingerprint_id");--> statement-breakpoint
CREATE INDEX "idx_generation_output_files_output" ON "generation_output_files" USING btree ("generation_output_id");--> statement-breakpoint
CREATE INDEX "idx_generation_output_files_workflow" ON "generation_output_files" USING btree ("generation_workflow_id");--> statement-breakpoint
CREATE INDEX "idx_generation_outputs_workflow" ON "generation_outputs" USING btree ("generation_workflow_id");--> statement-breakpoint
CREATE INDEX "idx_generation_outputs_parent" ON "generation_outputs" USING btree ("parent_output_id");--> statement-breakpoint
CREATE INDEX "idx_generation_outputs_prompt_version" ON "generation_outputs" USING btree ("prompt_version_id");--> statement-breakpoint
CREATE INDEX "idx_generation_outputs_model_route_version" ON "generation_outputs" USING btree ("model_route_version_id");--> statement-breakpoint
CREATE INDEX "idx_generation_outputs_expiry" ON "generation_outputs" USING btree ("expires_at") WHERE "generation_outputs"."deleted_at" IS NULL AND "generation_outputs"."retention_class" = 'temporary';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_generation_policies_active" ON "generation_policies" USING btree ("status") WHERE "generation_policies"."status" = 'active';--> statement-breakpoint
CREATE INDEX "idx_generation_policies_created_by" ON "generation_policies" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "idx_generation_provider_operations_workflow" ON "generation_provider_operations" USING btree ("generation_workflow_id");--> statement-breakpoint
CREATE INDEX "idx_generation_provider_operations_attempt" ON "generation_provider_operations" USING btree ("generation_attempt_id");--> statement-breakpoint
CREATE INDEX "idx_generation_provider_operations_model_route_version" ON "generation_provider_operations" USING btree ("model_route_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_generation_sources_asset_purpose" ON "generation_sources" USING btree ("generation_workflow_id","asset_id","purpose") WHERE "generation_sources"."asset_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_generation_sources_workflow" ON "generation_sources" USING btree ("generation_workflow_id");--> statement-breakpoint
CREATE INDEX "idx_generation_sources_asset" ON "generation_sources" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "idx_generation_workflows_created_by" ON "generation_workflows" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "idx_generation_workflows_product" ON "generation_workflows" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "idx_generation_workflows_audience" ON "generation_workflows" USING btree ("audience_id");--> statement-breakpoint
CREATE INDEX "idx_generation_workflows_funnel" ON "generation_workflows" USING btree ("funnel_id");--> statement-breakpoint
CREATE INDEX "idx_generation_workflows_cancel_requested_by" ON "generation_workflows" USING btree ("cancel_requested_by_user_id");--> statement-breakpoint
CREATE INDEX "idx_generation_workflows_active" ON "generation_workflows" USING btree ("created_at") WHERE "generation_workflows"."status" IN ('queued', 'running', 'cancel-requested');--> statement-breakpoint
CREATE UNIQUE INDEX "uq_model_route_versions_active" ON "model_route_versions" USING btree ("model_route_id") WHERE "model_route_versions"."status" = 'active';--> statement-breakpoint
CREATE INDEX "idx_model_route_versions_route" ON "model_route_versions" USING btree ("model_route_id");--> statement-breakpoint
CREATE INDEX "idx_model_route_versions_created_by" ON "model_route_versions" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "idx_model_routes_created_by" ON "model_routes" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "idx_products_created_by" ON "products" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "idx_prompt_templates_created_by" ON "prompt_templates" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_prompt_versions_active" ON "prompt_versions" USING btree ("prompt_template_id") WHERE "prompt_versions"."status" = 'active';--> statement-breakpoint
CREATE INDEX "idx_prompt_versions_template" ON "prompt_versions" USING btree ("prompt_template_id");--> statement-breakpoint
CREATE INDEX "idx_prompt_versions_created_by" ON "prompt_versions" USING btree ("created_by_user_id");--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_workflow_input_reference_check" CHECK ("assets"."purpose" <> 'workflow_input' OR "assets"."reference_status" = 'none');--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_purpose_check" CHECK ("assets"."purpose" IN ('library_reference', 'workflow_input'));