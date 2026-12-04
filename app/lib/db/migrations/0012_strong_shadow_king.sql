ALTER TABLE "generation_output_file_write_intents" DROP CONSTRAINT "fk_generation_output_file_write_intents_attempt_id";
--> statement-breakpoint
ALTER TABLE "generation_attempts" ADD CONSTRAINT "uq_generation_attempts_id_workflow" UNIQUE("id","generation_workflow_id");--> statement-breakpoint
ALTER TABLE "generation_output_file_write_intents" ADD CONSTRAINT "fk_generation_output_file_write_intents_attempt_workflow" FOREIGN KEY ("generation_attempt_id","generation_workflow_id") REFERENCES "public"."generation_attempts"("id","generation_workflow_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_prompt_templates_active_deliverable" ON "prompt_templates" USING btree ("deliverable_kind") WHERE "prompt_templates"."status" = 'active';--> statement-breakpoint
