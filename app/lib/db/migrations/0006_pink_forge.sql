ALTER TABLE "assets" ADD COLUMN "superseded_by_asset_id" uuid;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "fk_assets_superseded_by_asset_id" FOREIGN KEY ("superseded_by_asset_id") REFERENCES "public"."assets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_assets_superseded_by" ON "assets" USING btree ("superseded_by_asset_id");--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_superseded_replacement_check" CHECK (("assets"."reference_status" = 'superseded') = ("assets"."superseded_by_asset_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_superseded_not_self_check" CHECK ("assets"."superseded_by_asset_id" IS NULL OR "assets"."superseded_by_asset_id" <> "assets"."id");