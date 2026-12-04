CREATE TABLE "generation_output_file_write_intents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"generation_output_id" uuid NOT NULL,
	"generation_workflow_id" uuid NOT NULL,
	"generation_attempt_id" uuid NOT NULL,
	"item_index" integer NOT NULL,
	"pathname" text NOT NULL,
	"content_type" text NOT NULL,
	"pixel_width" integer NOT NULL,
	"pixel_height" integer NOT NULL,
	"size_in_bytes" bigint NOT NULL,
	"checksum_sha256" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_generation_output_file_write_intents_output_item" UNIQUE("generation_output_id","item_index"),
	CONSTRAINT "uq_generation_output_file_write_intents_pathname" UNIQUE("pathname"),
	CONSTRAINT "generation_output_file_write_intents_item_index_check" CHECK ("generation_output_file_write_intents"."item_index" >= 0),
	CONSTRAINT "generation_output_file_write_intents_pathname_check" CHECK ("generation_output_file_write_intents"."pathname" ~ ('^generated/' || "generation_output_file_write_intents"."generation_workflow_id" || '/' || "generation_output_file_write_intents"."generation_output_id" || '/' || "generation_output_file_write_intents"."id" || '\.(jpg|png|webp)$')),
	CONSTRAINT "generation_output_file_write_intents_content_type_check" CHECK ("generation_output_file_write_intents"."content_type" IN ('image/jpeg', 'image/png', 'image/webp')),
	CONSTRAINT "generation_output_file_write_intents_dimensions_check" CHECK ("generation_output_file_write_intents"."pixel_width" > 0 AND "generation_output_file_write_intents"."pixel_height" > 0),
	CONSTRAINT "generation_output_file_write_intents_size_check" CHECK ("generation_output_file_write_intents"."size_in_bytes" > 0),
	CONSTRAINT "generation_output_file_write_intents_checksum_check" CHECK ("generation_output_file_write_intents"."checksum_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "generation_output_file_write_intents_expiry_check" CHECK ("generation_output_file_write_intents"."expires_at" > "generation_output_file_write_intents"."created_at"),
	CONSTRAINT "generation_output_file_write_intents_immutable_check" CHECK ("generation_output_file_write_intents"."updated_at" = "generation_output_file_write_intents"."created_at")
);
--> statement-breakpoint
ALTER TABLE "generation_output_file_write_intents" ADD CONSTRAINT "fk_generation_output_file_write_intents_workflow_id" FOREIGN KEY ("generation_workflow_id") REFERENCES "public"."generation_workflows"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_output_file_write_intents" ADD CONSTRAINT "fk_generation_output_file_write_intents_attempt_id" FOREIGN KEY ("generation_attempt_id") REFERENCES "public"."generation_attempts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_generation_output_file_write_intents_workflow" ON "generation_output_file_write_intents" USING btree ("generation_workflow_id");--> statement-breakpoint
CREATE INDEX "idx_generation_output_file_write_intents_attempt" ON "generation_output_file_write_intents" USING btree ("generation_attempt_id");--> statement-breakpoint
CREATE INDEX "idx_generation_output_file_write_intents_expiry" ON "generation_output_file_write_intents" USING btree ("expires_at");