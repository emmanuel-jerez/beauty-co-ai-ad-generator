CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_user_id" uuid,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_events_actor_kind_check" CHECK ("audit_events"."actor_kind" IN ('user', 'system')),
	CONSTRAINT "audit_events_actor_check" CHECK (("audit_events"."actor_kind" = 'user') = ("audit_events"."actor_user_id" IS NOT NULL)),
	CONSTRAINT "audit_events_action_check" CHECK ("audit_events"."action" ~ '^[a-z0-9_]+(\.[a-z0-9_]+)+$'),
	CONSTRAINT "audit_events_target_type_check" CHECK ("audit_events"."target_type" ~ '^[a-z0-9_]+$'),
	CONSTRAINT "audit_events_target_id_check" CHECK ("audit_events"."target_id" IS NULL OR btrim("audit_events"."target_id") <> ''),
	CONSTRAINT "audit_events_append_only_check" CHECK ("audit_events"."updated_at" = "audit_events"."created_at")
);
--> statement-breakpoint
CREATE TABLE "outbox_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"idempotency_key" text NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp with time zone,
	"dispatched_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_outbox_events_idempotency_key" UNIQUE("idempotency_key"),
	CONSTRAINT "outbox_events_idempotency_key_check" CHECK (btrim("outbox_events"."idempotency_key") <> ''),
	CONSTRAINT "outbox_events_status_check" CHECK ("outbox_events"."status" IN ('pending', 'dispatching', 'dispatched', 'failed')),
	CONSTRAINT "outbox_events_event_type_check" CHECK ("outbox_events"."event_type" ~ '^[a-z0-9_]+(\.[a-z0-9_]+)+$'),
	CONSTRAINT "outbox_events_attempts_check" CHECK ("outbox_events"."attempts" >= 0),
	CONSTRAINT "outbox_events_dispatched_check" CHECK (("outbox_events"."status" = 'dispatched') = ("outbox_events"."dispatched_at" IS NOT NULL)),
	CONSTRAINT "outbox_events_claimed_check" CHECK ("outbox_events"."status" <> 'dispatching' OR "outbox_events"."claimed_at" IS NOT NULL),
	CONSTRAINT "outbox_events_failed_check" CHECK ("outbox_events"."status" <> 'failed' OR "outbox_events"."last_error" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "fk_audit_events_actor_user_id" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_audit_events_created_at" ON "audit_events" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_audit_events_target" ON "audit_events" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE INDEX "idx_audit_events_actor" ON "audit_events" USING btree ("actor_user_id");--> statement-breakpoint
CREATE INDEX "idx_outbox_events_claimable" ON "outbox_events" USING btree ("available_at") WHERE "outbox_events"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "idx_outbox_events_claimed" ON "outbox_events" USING btree ("claimed_at") WHERE "outbox_events"."status" = 'dispatching';