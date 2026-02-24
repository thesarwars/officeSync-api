DROP INDEX "tokens_user_id_provider_unique";--> statement-breakpoint
ALTER TABLE "tokens" ADD CONSTRAINT "tokens_user_id_provider_unique" UNIQUE("user_id","provider");