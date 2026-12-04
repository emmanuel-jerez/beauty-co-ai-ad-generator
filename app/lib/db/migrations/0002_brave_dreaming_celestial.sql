CREATE TABLE "blob_upload_intents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"pathname" text NOT NULL,
	"content_type" text NOT NULL,
	"maximum_size_in_bytes" bigint NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"authorized_at" timestamp with time zone,
	"uploaded_at" timestamp with time zone,
	"blob_size" bigint,
	"etag" text,
	"expiration_claim_id" uuid,
	"expiration_claimed_at" timestamp with time zone,
	"expired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_blob_upload_intents_pathname" UNIQUE("pathname"),
	CONSTRAINT "blob_upload_intents_pathname_check" CHECK ("blob_upload_intents"."pathname" ~ '^quarantine/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/original\.(jpg|png|webp|avif|gif|tiff|svg)$'),
	CONSTRAINT "blob_upload_intents_content_type_check" CHECK ("blob_upload_intents"."content_type" IN ('image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif', 'image/tiff', 'image/svg+xml')),
	CONSTRAINT "blob_upload_intents_maximum_size_check" CHECK ("blob_upload_intents"."maximum_size_in_bytes" > 0),
	CONSTRAINT "blob_upload_intents_uploaded_blob_check" CHECK (("blob_upload_intents"."uploaded_at" IS NULL) = ("blob_upload_intents"."blob_size" IS NULL) AND ("blob_upload_intents"."uploaded_at" IS NULL) = ("blob_upload_intents"."etag" IS NULL)),
	CONSTRAINT "blob_upload_intents_blob_size_check" CHECK ("blob_upload_intents"."blob_size" IS NULL OR ("blob_upload_intents"."blob_size" >= 0 AND "blob_upload_intents"."blob_size" <= "blob_upload_intents"."maximum_size_in_bytes")),
	CONSTRAINT "blob_upload_intents_expiration_claim_check" CHECK (("blob_upload_intents"."expiration_claim_id" IS NULL) = ("blob_upload_intents"."expiration_claimed_at" IS NULL)),
	CONSTRAINT "blob_upload_intents_expired_check" CHECK ("blob_upload_intents"."expired_at" IS NULL OR ("blob_upload_intents"."expiration_claim_id" IS NULL AND "blob_upload_intents"."expiration_claimed_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "blob_upload_intents" ADD CONSTRAINT "fk_blob_upload_intents_actor_user_id" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_blob_upload_intents_expiry" ON "blob_upload_intents" USING btree ("expires_at") WHERE "blob_upload_intents"."expired_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_blob_upload_intents_actor" ON "blob_upload_intents" USING btree ("actor_user_id");