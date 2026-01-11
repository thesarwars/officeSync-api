ALTER TABLE "files" ADD COLUMN "original_name" text;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "metadata" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "tokens_user_id_provider_unique" ON "tokens" USING btree ("user_id","provider") WHERE "tokens"."deleted_at" IS NULL;