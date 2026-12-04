CREATE TABLE "asset_derivatives" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"pathname" text NOT NULL,
	"content_type" text NOT NULL,
	"pixel_width" integer NOT NULL,
	"pixel_height" integer NOT NULL,
	"size_in_bytes" bigint NOT NULL,
	"checksum_sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_asset_derivatives_pathname" UNIQUE("pathname"),
	CONSTRAINT "uq_asset_derivatives_asset_kind" UNIQUE("asset_id","kind"),
	CONSTRAINT "asset_derivatives_kind_check" CHECK ("asset_derivatives"."kind" IN ('preview', 'thumbnail')),
	CONSTRAINT "asset_derivatives_content_type_check" CHECK ("asset_derivatives"."content_type" IN ('image/jpeg', 'image/png', 'image/webp')),
	CONSTRAINT "asset_derivatives_pathname_check" CHECK ("asset_derivatives"."pathname" ~ ('^previews/' || "asset_derivatives"."asset_id" || '/' || "asset_derivatives"."kind" || '\.(jpg|png|webp)$')),
	CONSTRAINT "asset_derivatives_dimensions_check" CHECK ("asset_derivatives"."pixel_width" > 0 AND "asset_derivatives"."pixel_height" > 0),
	CONSTRAINT "asset_derivatives_size_check" CHECK ("asset_derivatives"."size_in_bytes" > 0),
	CONSTRAINT "asset_derivatives_checksum_sha256_check" CHECK ("asset_derivatives"."checksum_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"original_filename" text NOT NULL,
	"content_type" text NOT NULL,
	"size_in_bytes" bigint,
	"checksum_sha256" text,
	"pixel_width" integer,
	"pixel_height" integer,
	"processing_status" text DEFAULT 'uploading' NOT NULL,
	"processing_rejection_reason" text,
	"reference_status" text DEFAULT 'none' NOT NULL,
	"retention_class" text DEFAULT 'temporary' NOT NULL,
	"approved_at" timestamp with time zone,
	"approved_by_user_id" uuid,
	"expires_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assets_purpose_check" CHECK ("assets"."purpose" IN ('library_reference')),
	CONSTRAINT "assets_original_filename_check" CHECK (btrim("assets"."original_filename") <> ''),
	CONSTRAINT "assets_content_type_check" CHECK ("assets"."content_type" IN ('image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif', 'image/tiff', 'image/svg+xml')),
	CONSTRAINT "assets_size_check" CHECK ("assets"."size_in_bytes" IS NULL OR "assets"."size_in_bytes" > 0),
	CONSTRAINT "assets_checksum_sha256_check" CHECK ("assets"."checksum_sha256" IS NULL OR "assets"."checksum_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "assets_pixel_dimensions_check" CHECK ((("assets"."pixel_width" IS NULL) = ("assets"."pixel_height" IS NULL)) AND ("assets"."pixel_width" IS NULL OR ("assets"."pixel_width" > 0 AND "assets"."pixel_height" > 0))),
	CONSTRAINT "assets_processing_status_check" CHECK ("assets"."processing_status" IN ('uploading', 'quarantined', 'processing', 'ready', 'rejected')),
	CONSTRAINT "assets_processing_rejection_check" CHECK (("assets"."processing_status" = 'rejected') = ("assets"."processing_rejection_reason" IS NOT NULL)),
	CONSTRAINT "assets_ready_checksum_check" CHECK ("assets"."processing_status" <> 'ready' OR "assets"."checksum_sha256" IS NOT NULL),
	CONSTRAINT "assets_reference_status_check" CHECK ("assets"."reference_status" IN ('none', 'candidate', 'approved', 'rejected', 'superseded')),
	CONSTRAINT "assets_reference_ready_check" CHECK ("assets"."reference_status" = 'none' OR "assets"."processing_status" = 'ready'),
	CONSTRAINT "assets_retention_class_check" CHECK ("assets"."retention_class" IN ('temporary', 'permanent')),
	CONSTRAINT "assets_approval_pair_check" CHECK (("assets"."approved_at" IS NULL) = ("assets"."approved_by_user_id" IS NULL)),
	CONSTRAINT "assets_reference_approval_check" CHECK (("assets"."reference_status" IN ('approved', 'superseded')) = ("assets"."approved_at" IS NOT NULL)),
	CONSTRAINT "assets_approved_permanent_check" CHECK ("assets"."reference_status" NOT IN ('approved', 'superseded') OR "assets"."retention_class" = 'permanent'),
	CONSTRAINT "assets_permanent_expiry_check" CHECK ("assets"."retention_class" = 'temporary' OR "assets"."expires_at" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "blob_upload_intents" ADD COLUMN "asset_id" uuid;--> statement-breakpoint
ALTER TABLE "asset_derivatives" ADD CONSTRAINT "fk_asset_derivatives_asset_id" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "fk_assets_created_by_user_id" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "fk_assets_approved_by_user_id" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_assets_created_by" ON "assets" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "idx_assets_approved_by" ON "assets" USING btree ("approved_by_user_id");--> statement-breakpoint
CREATE INDEX "idx_assets_library" ON "assets" USING btree ("approved_at" DESC NULLS LAST) WHERE "assets"."reference_status" = 'approved';--> statement-breakpoint
CREATE INDEX "idx_assets_review_queue" ON "assets" USING btree ("created_at") WHERE "assets"."reference_status" = 'candidate';--> statement-breakpoint
CREATE INDEX "idx_assets_processing_active" ON "assets" USING btree ("created_at") WHERE "assets"."processing_status" NOT IN ('ready', 'rejected');--> statement-breakpoint
ALTER TABLE "blob_upload_intents" ADD CONSTRAINT "fk_blob_upload_intents_asset_id" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blob_upload_intents" ADD CONSTRAINT "uq_blob_upload_intents_asset_id" UNIQUE("asset_id");