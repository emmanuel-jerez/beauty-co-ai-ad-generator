CREATE TABLE "generation_concept_cooldowns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"approval_id" uuid NOT NULL,
	"generation_output_id" uuid NOT NULL,
	"generation_attempt_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"generation_fingerprint_id" uuid NOT NULL,
	"fingerprint_expires_at" timestamp with time zone NOT NULL,
	"generation_policy_id" uuid NOT NULL,
	"cooldown_until" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_generation_concept_cooldowns_approval" UNIQUE("approval_id"),
	CONSTRAINT "generation_concept_cooldowns_outcome_check" CHECK ("generation_concept_cooldowns"."outcome" IN ('approved', 'rejected')),
	CONSTRAINT "generation_concept_cooldowns_window_check" CHECK ("generation_concept_cooldowns"."cooldown_until" > "generation_concept_cooldowns"."created_at"),
	CONSTRAINT "generation_concept_cooldowns_fingerprint_bound_check" CHECK ("generation_concept_cooldowns"."cooldown_until" <= "generation_concept_cooldowns"."fingerprint_expires_at"),
	CONSTRAINT "generation_concept_cooldowns_immutable_check" CHECK ("generation_concept_cooldowns"."updated_at" = "generation_concept_cooldowns"."created_at")
);
--> statement-breakpoint
ALTER TABLE "generation_concept_cooldowns" ADD CONSTRAINT "fk_generation_concept_cooldowns_approval" FOREIGN KEY ("approval_id","generation_output_id","outcome") REFERENCES "public"."approvals"("id","generation_output_id","status") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_concept_cooldowns" ADD CONSTRAINT "fk_generation_concept_cooldowns_output_attempt" FOREIGN KEY ("generation_output_id","generation_attempt_id") REFERENCES "public"."generation_outputs"("id","generation_attempt_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_concept_cooldowns" ADD CONSTRAINT "fk_generation_concept_cooldowns_fingerprint" FOREIGN KEY ("generation_fingerprint_id","generation_attempt_id","fingerprint_expires_at") REFERENCES "public"."generation_fingerprints"("id","generation_attempt_id","expires_at") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_concept_cooldowns" ADD CONSTRAINT "fk_generation_concept_cooldowns_generation_policy_id" FOREIGN KEY ("generation_policy_id") REFERENCES "public"."generation_policies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_generation_concept_cooldowns_active" ON "generation_concept_cooldowns" USING btree ("cooldown_until");--> statement-breakpoint
CREATE INDEX "idx_generation_concept_cooldowns_output" ON "generation_concept_cooldowns" USING btree ("generation_output_id");--> statement-breakpoint
CREATE INDEX "idx_generation_concept_cooldowns_fingerprint" ON "generation_concept_cooldowns" USING btree ("generation_fingerprint_id");--> statement-breakpoint
CREATE INDEX "idx_generation_concept_cooldowns_policy" ON "generation_concept_cooldowns" USING btree ("generation_policy_id");--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "fk_assets_generated_from_output_file" FOREIGN KEY ("generated_from_output_file_id","generated_from_output_id") REFERENCES "public"."generation_output_files"("id","generation_output_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_outputs" ADD CONSTRAINT "fk_generation_outputs_workflow_parent" FOREIGN KEY ("generation_workflow_id","parent_output_id") REFERENCES "public"."generation_workflows"("id","parent_output_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_workflows" ADD CONSTRAINT "fk_generation_workflows_parent_output_kind" FOREIGN KEY ("parent_output_id","deliverable_kind") REFERENCES "public"."generation_outputs"("id","deliverable_kind") ON DELETE restrict ON UPDATE no action;