CREATE TABLE "asset_retrieval_projection_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"projection_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"provider_file_id" text,
	"provider_vector_store_file_id" text,
	"last_error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_retrieval_projection_operations_kind_check" CHECK ("asset_retrieval_projection_operations"."kind" IN ('create_file', 'attach_file', 'detach_file', 'delete_file')),
	CONSTRAINT "asset_retrieval_projection_operations_status_check" CHECK ("asset_retrieval_projection_operations"."status" IN ('pending', 'succeeded', 'failed')),
	CONSTRAINT "asset_retrieval_projection_operations_success_check" CHECK ("asset_retrieval_projection_operations"."status" <> 'succeeded' OR "asset_retrieval_projection_operations"."provider_file_id" IS NOT NULL),
	CONSTRAINT "asset_retrieval_projection_operations_attachment_check" CHECK ("asset_retrieval_projection_operations"."kind" <> 'attach_file' OR "asset_retrieval_projection_operations"."status" <> 'succeeded' OR "asset_retrieval_projection_operations"."provider_vector_store_file_id" IS NOT NULL),
	CONSTRAINT "asset_retrieval_projection_operations_failure_check" CHECK (("asset_retrieval_projection_operations"."status" = 'failed') = ("asset_retrieval_projection_operations"."last_error_code" IS NOT NULL)),
	CONSTRAINT "asset_retrieval_projection_operations_error_code_check" CHECK ("asset_retrieval_projection_operations"."last_error_code" IS NULL OR "asset_retrieval_projection_operations"."last_error_code" ~ '^[a-z][a-z0-9_]*$')
);
--> statement-breakpoint
CREATE TABLE "asset_retrieval_projections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"representation_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"vector_store_id" text NOT NULL,
	"desired_state" text DEFAULT 'present' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"provider_file_id" text,
	"provider_vector_store_file_id" text,
	"provider_ingestion_status" text,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"last_attempt_at" timestamp with time zone,
	"claim_id" uuid,
	"claimed_at" timestamp with time zone,
	"last_error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_asset_retrieval_projections_identity" UNIQUE("representation_id","environment","vector_store_id"),
	CONSTRAINT "uq_asset_retrieval_projections_provider_file" UNIQUE("provider_file_id"),
	CONSTRAINT "asset_retrieval_projections_environment_check" CHECK ("asset_retrieval_projections"."environment" ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
	CONSTRAINT "asset_retrieval_projections_vector_store_check" CHECK ("asset_retrieval_projections"."vector_store_id" ~ '^vs_[A-Za-z0-9_-]+$'),
	CONSTRAINT "asset_retrieval_projections_desired_state_check" CHECK ("asset_retrieval_projections"."desired_state" IN ('present', 'absent')),
	CONSTRAINT "asset_retrieval_projections_status_check" CHECK ("asset_retrieval_projections"."status" IN ('pending', 'creating_file', 'attaching', 'indexing', 'ready', 'removing', 'absent', 'failed')),
	CONSTRAINT "asset_retrieval_projections_provider_ids_check" CHECK ("asset_retrieval_projections"."provider_vector_store_file_id" IS NULL OR "asset_retrieval_projections"."provider_file_id" IS NOT NULL),
	CONSTRAINT "asset_retrieval_projections_ingestion_check" CHECK ("asset_retrieval_projections"."provider_ingestion_status" IS NULL OR "asset_retrieval_projections"."provider_vector_store_file_id" IS NOT NULL),
	CONSTRAINT "asset_retrieval_projections_ingestion_status_check" CHECK ("asset_retrieval_projections"."provider_ingestion_status" IS NULL OR "asset_retrieval_projections"."provider_ingestion_status" IN ('in_progress', 'completed', 'cancelled', 'failed')),
	CONSTRAINT "asset_retrieval_projections_ready_check" CHECK ("asset_retrieval_projections"."status" <> 'ready' OR ("asset_retrieval_projections"."desired_state" = 'present' AND "asset_retrieval_projections"."provider_file_id" IS NOT NULL AND "asset_retrieval_projections"."provider_vector_store_file_id" IS NOT NULL AND "asset_retrieval_projections"."provider_ingestion_status" = 'completed')),
	CONSTRAINT "asset_retrieval_projections_absent_check" CHECK ("asset_retrieval_projections"."status" <> 'absent' OR ("asset_retrieval_projections"."desired_state" = 'absent' AND "asset_retrieval_projections"."provider_file_id" IS NULL AND "asset_retrieval_projections"."provider_vector_store_file_id" IS NULL AND "asset_retrieval_projections"."provider_ingestion_status" IS NULL)),
	CONSTRAINT "asset_retrieval_projections_desired_status_check" CHECK (("asset_retrieval_projections"."desired_state" = 'present' AND "asset_retrieval_projections"."status" NOT IN ('removing', 'absent')) OR ("asset_retrieval_projections"."desired_state" = 'absent' AND "asset_retrieval_projections"."status" NOT IN ('creating_file', 'attaching', 'indexing', 'ready'))),
	CONSTRAINT "asset_retrieval_projections_attempt_check" CHECK (("asset_retrieval_projections"."attempt_count" = 0) = ("asset_retrieval_projections"."last_attempt_at" IS NULL)),
	CONSTRAINT "asset_retrieval_projections_claim_check" CHECK (("asset_retrieval_projections"."claim_id" IS NULL) = ("asset_retrieval_projections"."claimed_at" IS NULL)),
	CONSTRAINT "asset_retrieval_projections_failure_check" CHECK (("asset_retrieval_projections"."status" = 'failed') = ("asset_retrieval_projections"."last_error_code" IS NOT NULL)),
	CONSTRAINT "asset_retrieval_projections_error_code_check" CHECK ("asset_retrieval_projections"."last_error_code" IS NULL OR "asset_retrieval_projections"."last_error_code" ~ '^[a-z][a-z0-9_]*$')
);
--> statement-breakpoint
ALTER TABLE "asset_retrieval_projection_operations" ADD CONSTRAINT "fk_asset_retrieval_projection_operations_projection_id" FOREIGN KEY ("projection_id") REFERENCES "public"."asset_retrieval_projections"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_retrieval_projections" ADD CONSTRAINT "fk_asset_retrieval_projections_representation_id" FOREIGN KEY ("representation_id") REFERENCES "public"."asset_image_representations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_asset_retrieval_projection_operations_pending" ON "asset_retrieval_projection_operations" USING btree ("projection_id","kind") WHERE "asset_retrieval_projection_operations"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "idx_asset_retrieval_projection_operations_projection" ON "asset_retrieval_projection_operations" USING btree ("projection_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_asset_retrieval_projections_reconcile" ON "asset_retrieval_projections" USING btree ("environment","vector_store_id","status");--> statement-breakpoint
CREATE INDEX "idx_asset_retrieval_projections_representation" ON "asset_retrieval_projections" USING btree ("representation_id");