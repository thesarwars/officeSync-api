ALTER TABLE "reminders" RENAME COLUMN "body" TO "title";--> statement-breakpoint
ALTER TABLE "reminders" ADD COLUMN "conversation_id" text;