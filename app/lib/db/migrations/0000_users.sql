CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clerk_user_id" text NOT NULL,
	"email" text NOT NULL,
	"display_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_users_clerk_user_id" UNIQUE("clerk_user_id"),
	CONSTRAINT "uq_users_email" UNIQUE("email"),
	CONSTRAINT "users_clerk_user_id_check" CHECK (btrim("users"."clerk_user_id") <> ''),
	CONSTRAINT "users_email_check" CHECK ("users"."email" = lower(btrim("users"."email")) AND "users"."email" LIKE '%_@_%.__%'),
	CONSTRAINT "users_display_name_check" CHECK ("users"."display_name" IS NULL OR btrim("users"."display_name") <> '')
);
