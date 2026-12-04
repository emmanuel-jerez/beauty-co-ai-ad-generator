CREATE TABLE "asset_image_representation_jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"asset_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source_checksum_sha256" text NOT NULL,
	"representation_version" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"retry_generation" integer DEFAULT 0 NOT NULL,
	"result_representation_id" uuid,
	"last_error_code" text,
	"last_attempt_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_asset_image_representation_jobs_identity" UNIQUE("asset_id","source_checksum_sha256","kind","representation_version"),
	CONSTRAINT "asset_image_representation_jobs_kind_check" CHECK ("asset_image_representation_jobs"."kind" IN ('visual_profile')),
	CONSTRAINT "asset_image_representation_jobs_checksum_check" CHECK ("asset_image_representation_jobs"."source_checksum_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "asset_image_representation_jobs_version_check" CHECK ("asset_image_representation_jobs"."representation_version" ~ '^[a-z0-9][a-z0-9._-]*$'),
	CONSTRAINT "asset_image_representation_jobs_status_check" CHECK ("asset_image_representation_jobs"."status" IN ('pending', 'processing', 'ready', 'failed')),
	CONSTRAINT "asset_image_representation_jobs_attempts_check" CHECK ("asset_image_representation_jobs"."attempt_count" >= 0 AND "asset_image_representation_jobs"."retry_generation" >= 0),
	CONSTRAINT "asset_image_representation_jobs_attempt_time_check" CHECK (("asset_image_representation_jobs"."attempt_count" = 0) = ("asset_image_representation_jobs"."last_attempt_at" IS NULL)),
	CONSTRAINT "asset_image_representation_jobs_result_check" CHECK (("asset_image_representation_jobs"."status" = 'ready') = ("asset_image_representation_jobs"."result_representation_id" IS NOT NULL)),
	CONSTRAINT "asset_image_representation_jobs_failure_check" CHECK (("asset_image_representation_jobs"."status" = 'failed') = ("asset_image_representation_jobs"."last_error_code" IS NOT NULL)),
	CONSTRAINT "asset_image_representation_jobs_error_code_check" CHECK ("asset_image_representation_jobs"."last_error_code" IS NULL OR "asset_image_representation_jobs"."last_error_code" ~ '^[a-z][a-z0-9_]*$')
);
--> statement-breakpoint
CREATE TABLE "asset_image_representations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source_checksum_sha256" text NOT NULL,
	"representation_version" text NOT NULL,
	"schema_version" text NOT NULL,
	"prompt_version" text NOT NULL,
	"model_route_version" text NOT NULL,
	"model" text NOT NULL,
	"profile" jsonb NOT NULL,
	"searchable_markdown" text NOT NULL,
	"provider_response_id" text NOT NULL,
	"usage" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_asset_image_representations_identity" UNIQUE("asset_id","source_checksum_sha256","kind","representation_version"),
	CONSTRAINT "uq_asset_image_representations_provider_response" UNIQUE("provider_response_id"),
	CONSTRAINT "asset_image_representations_kind_check" CHECK ("asset_image_representations"."kind" IN ('visual_profile')),
	CONSTRAINT "asset_image_representations_checksum_check" CHECK ("asset_image_representations"."source_checksum_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "asset_image_representations_versions_check" CHECK ("asset_image_representations"."representation_version" ~ '^[a-z0-9][a-z0-9._-]*$' AND "asset_image_representations"."schema_version" ~ '^[a-z0-9][a-z0-9._-]*$' AND "asset_image_representations"."prompt_version" ~ '^[a-z0-9][a-z0-9._-]*$' AND "asset_image_representations"."model_route_version" ~ '^[a-z0-9][a-z0-9._-]*$'),
	CONSTRAINT "asset_image_representations_model_check" CHECK (btrim("asset_image_representations"."model") <> ''),
	CONSTRAINT "asset_image_representations_markdown_check" CHECK (btrim("asset_image_representations"."searchable_markdown") <> ''),
	CONSTRAINT "asset_image_representations_response_check" CHECK (btrim("asset_image_representations"."provider_response_id") <> ''),
	CONSTRAINT "asset_image_representations_immutable_check" CHECK ("asset_image_representations"."updated_at" = "asset_image_representations"."created_at")
);
--> statement-breakpoint
ALTER TABLE "asset_image_representation_jobs" ADD CONSTRAINT "fk_asset_image_representation_jobs_asset_id" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_image_representation_jobs" ADD CONSTRAINT "fk_asset_image_representation_jobs_result_id" FOREIGN KEY ("result_representation_id") REFERENCES "public"."asset_image_representations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_image_representations" ADD CONSTRAINT "fk_asset_image_representations_asset_id" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_asset_image_representation_jobs_claimable" ON "asset_image_representation_jobs" USING btree ("created_at") WHERE "asset_image_representation_jobs"."status" IN ('pending', 'processing');--> statement-breakpoint
CREATE INDEX "idx_asset_image_representation_jobs_asset" ON "asset_image_representation_jobs" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "idx_asset_image_representations_asset" ON "asset_image_representations" USING btree ("asset_id");