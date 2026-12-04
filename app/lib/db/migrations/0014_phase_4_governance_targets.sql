CREATE TABLE "approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"generation_output_id" uuid NOT NULL,
	"generation_workflow_id" uuid NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"requested_by_user_id" uuid NOT NULL,
	"decided_by_user_id" uuid,
	"decided_at" timestamp with time zone,
	"feedback" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_approvals_id_output_status" UNIQUE("id","generation_output_id","status"),
	CONSTRAINT "approvals_status_check" CHECK ("approvals"."status" IN ('requested', 'approved', 'rejected')),
	CONSTRAINT "approvals_decided_check" CHECK (("approvals"."status" IN ('approved', 'rejected')) = ("approvals"."decided_at" IS NOT NULL)),
	CONSTRAINT "approvals_decider_check" CHECK (("approvals"."decided_at" IS NULL) = ("approvals"."decided_by_user_id" IS NULL)),
	CONSTRAINT "approvals_feedback_check" CHECK (("approvals"."status" <> 'rejected' OR "approvals"."feedback" IS NOT NULL) AND ("approvals"."status" <> 'requested' OR "approvals"."feedback" IS NULL)),
	CONSTRAINT "approvals_feedback_blank_check" CHECK ("approvals"."feedback" IS NULL OR btrim("approvals"."feedback") <> '')
);
--> statement-breakpoint
CREATE TABLE "exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"generation_output_id" uuid NOT NULL,
	"generation_workflow_id" uuid NOT NULL,
	"requested_by_user_id" uuid NOT NULL,
	"format" text NOT NULL,
	"format_version" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"pathname" text NOT NULL,
	"content_type" text NOT NULL,
	"size_in_bytes" bigint,
	"checksum_sha256" text,
	"error_code" text,
	"expires_at" timestamp with time zone NOT NULL,
	"ready_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_exports_pathname" UNIQUE("pathname"),
	CONSTRAINT "exports_format_check" CHECK ("exports"."format" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "exports_format_version_check" CHECK ("exports"."format_version" ~ '^[a-z0-9][a-z0-9._-]*$'),
	CONSTRAINT "exports_status_check" CHECK ("exports"."status" IN ('pending', 'ready', 'failed')),
	CONSTRAINT "exports_pathname_check" CHECK ("exports"."pathname" ~ ('^exports/' || "exports"."id" || '/package\.[a-z0-9]{1,10}$')),
	CONSTRAINT "exports_content_type_check" CHECK ("exports"."content_type" ~ '^[a-z0-9][a-z0-9.+-]*/[a-z0-9][a-z0-9.+-]*$'),
	CONSTRAINT "exports_ready_check" CHECK (("exports"."status" = 'ready') = ("exports"."ready_at" IS NOT NULL AND "exports"."checksum_sha256" IS NOT NULL AND "exports"."size_in_bytes" IS NOT NULL)),
	CONSTRAINT "exports_ready_facts_check" CHECK ("exports"."status" = 'ready' OR ("exports"."ready_at" IS NULL AND "exports"."checksum_sha256" IS NULL AND "exports"."size_in_bytes" IS NULL)),
	CONSTRAINT "exports_failure_check" CHECK (("exports"."status" = 'failed') = ("exports"."error_code" IS NOT NULL)),
	CONSTRAINT "exports_error_code_check" CHECK ("exports"."error_code" IS NULL OR "exports"."error_code" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "exports_checksum_check" CHECK ("exports"."checksum_sha256" IS NULL OR "exports"."checksum_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "exports_size_check" CHECK ("exports"."size_in_bytes" IS NULL OR "exports"."size_in_bytes" > 0),
	CONSTRAINT "exports_expiry_check" CHECK ("exports"."expires_at" > "exports"."created_at")
);
--> statement-breakpoint
CREATE TABLE "generation_reuse_authorizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"generation_workflow_id" uuid NOT NULL,
	"prior_output_id" uuid NOT NULL,
	"authorized_by_user_id" uuid NOT NULL,
	"permits_exact_copy" boolean DEFAULT false NOT NULL,
	"reason" text NOT NULL,
	"consumed_at" timestamp with time zone,
	"consumed_by_attempt_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_generation_reuse_authorizations_target" UNIQUE("generation_workflow_id","prior_output_id"),
	CONSTRAINT "generation_reuse_authorizations_reason_check" CHECK (btrim("generation_reuse_authorizations"."reason") <> ''),
	CONSTRAINT "generation_reuse_authorizations_consumed_check" CHECK (("generation_reuse_authorizations"."consumed_at" IS NULL) = ("generation_reuse_authorizations"."consumed_by_attempt_id" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "generated_from_output_id" uuid;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "generated_from_output_file_id" uuid;--> statement-breakpoint
ALTER TABLE "generation_outputs" ADD COLUMN "promoted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "generation_outputs" ADD COLUMN "promoted_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "generation_workflows" ADD COLUMN "parent_output_id" uuid;--> statement-breakpoint
ALTER TABLE "generation_workflows" ADD COLUMN "iteration_feedback" text;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "fk_approvals_output_workflow" FOREIGN KEY ("generation_output_id","generation_workflow_id") REFERENCES "public"."generation_outputs"("id","generation_workflow_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "fk_approvals_requested_by_user_id" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "fk_approvals_decided_by_user_id" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exports" ADD CONSTRAINT "fk_exports_output_workflow" FOREIGN KEY ("generation_output_id","generation_workflow_id") REFERENCES "public"."generation_outputs"("id","generation_workflow_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exports" ADD CONSTRAINT "fk_exports_requested_by_user_id" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_reuse_authorizations" ADD CONSTRAINT "fk_generation_reuse_authorizations_generation_workflow_id" FOREIGN KEY ("generation_workflow_id") REFERENCES "public"."generation_workflows"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_reuse_authorizations" ADD CONSTRAINT "fk_generation_reuse_authorizations_prior_output_id" FOREIGN KEY ("prior_output_id") REFERENCES "public"."generation_outputs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_reuse_authorizations" ADD CONSTRAINT "fk_generation_reuse_authorizations_authorized_by_user_id" FOREIGN KEY ("authorized_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_reuse_authorizations" ADD CONSTRAINT "fk_generation_reuse_authorizations_consumed_attempt" FOREIGN KEY ("consumed_by_attempt_id","generation_workflow_id") REFERENCES "public"."generation_attempts"("id","generation_workflow_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_approvals_open" ON "approvals" USING btree ("generation_output_id") WHERE "approvals"."status" = 'requested';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_approvals_decided" ON "approvals" USING btree ("generation_output_id") WHERE "approvals"."status" IN ('approved', 'rejected');--> statement-breakpoint
CREATE INDEX "idx_approvals_output" ON "approvals" USING btree ("generation_output_id");--> statement-breakpoint
CREATE INDEX "idx_approvals_workflow" ON "approvals" USING btree ("generation_workflow_id");--> statement-breakpoint
CREATE INDEX "idx_approvals_requested_by" ON "approvals" USING btree ("requested_by_user_id");--> statement-breakpoint
CREATE INDEX "idx_approvals_decided_by" ON "approvals" USING btree ("decided_by_user_id");--> statement-breakpoint
CREATE INDEX "idx_approvals_queue" ON "approvals" USING btree ("created_at") WHERE "approvals"."status" = 'requested';--> statement-breakpoint
CREATE INDEX "idx_exports_output" ON "exports" USING btree ("generation_output_id");--> statement-breakpoint
CREATE INDEX "idx_exports_workflow" ON "exports" USING btree ("generation_workflow_id");--> statement-breakpoint
CREATE INDEX "idx_exports_requested_by" ON "exports" USING btree ("requested_by_user_id");--> statement-breakpoint
CREATE INDEX "idx_exports_expiry" ON "exports" USING btree ("expires_at") WHERE "exports"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_exports_pending" ON "exports" USING btree ("created_at") WHERE "exports"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "idx_generation_reuse_authorizations_prior_output" ON "generation_reuse_authorizations" USING btree ("prior_output_id");--> statement-breakpoint
CREATE INDEX "idx_generation_reuse_authorizations_authorized_by" ON "generation_reuse_authorizations" USING btree ("authorized_by_user_id");--> statement-breakpoint
CREATE INDEX "idx_generation_reuse_authorizations_consumed_attempt" ON "generation_reuse_authorizations" USING btree ("consumed_by_attempt_id");--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "fk_assets_generated_from_output_id" FOREIGN KEY ("generated_from_output_id") REFERENCES "public"."generation_outputs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_outputs" ADD CONSTRAINT "fk_generation_outputs_promoted_by_user_id" FOREIGN KEY ("promoted_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_assets_generated_from_output" ON "assets" USING btree ("generated_from_output_id");--> statement-breakpoint
CREATE INDEX "idx_generation_outputs_promoted_by" ON "generation_outputs" USING btree ("promoted_by_user_id");--> statement-breakpoint
CREATE INDEX "idx_generation_workflows_parent_output" ON "generation_workflows" USING btree ("parent_output_id");--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "uq_assets_generated_from_output_file_id" UNIQUE("generated_from_output_file_id");--> statement-breakpoint
ALTER TABLE "generation_fingerprints" ADD CONSTRAINT "uq_generation_fingerprints_id_attempt_expiry" UNIQUE("id","generation_attempt_id","expires_at");--> statement-breakpoint
ALTER TABLE "generation_output_files" ADD CONSTRAINT "uq_generation_output_files_id_output" UNIQUE("id","generation_output_id");--> statement-breakpoint
ALTER TABLE "generation_outputs" ADD CONSTRAINT "uq_generation_outputs_id_deliverable_kind" UNIQUE("id","deliverable_kind");--> statement-breakpoint
ALTER TABLE "generation_outputs" ADD CONSTRAINT "uq_generation_outputs_id_attempt" UNIQUE("id","generation_attempt_id");--> statement-breakpoint
ALTER TABLE "generation_workflows" ADD CONSTRAINT "uq_generation_workflows_id_parent_output" UNIQUE("id","parent_output_id");--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_generated_origin_check" CHECK ("assets"."generated_from_output_file_id" IS NULL OR "assets"."generated_from_output_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_generated_origin_purpose_check" CHECK ("assets"."generated_from_output_id" IS NULL OR "assets"."purpose" = 'library_reference');--> statement-breakpoint
ALTER TABLE "generation_outputs" ADD CONSTRAINT "generation_outputs_promoted_check" CHECK (("generation_outputs"."retention_class" = 'permanent') = ("generation_outputs"."promoted_at" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "generation_outputs" ADD CONSTRAINT "generation_outputs_promoted_actor_check" CHECK (("generation_outputs"."promoted_at" IS NULL) = ("generation_outputs"."promoted_by_user_id" IS NULL));--> statement-breakpoint
ALTER TABLE "generation_workflows" ADD CONSTRAINT "generation_workflows_iteration_check" CHECK (("generation_workflows"."parent_output_id" IS NULL) = ("generation_workflows"."iteration_feedback" IS NULL));--> statement-breakpoint
ALTER TABLE "generation_workflows" ADD CONSTRAINT "generation_workflows_iteration_feedback_check" CHECK ("generation_workflows"."iteration_feedback" IS NULL OR btrim("generation_workflows"."iteration_feedback") <> '');