ALTER TABLE "plans" ADD COLUMN "price_amount_yearly" integer;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "discount_percent" integer;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "limits" jsonb;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "stripe_product_id" text;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "stripe_price_id_monthly" text;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "stripe_price_id_yearly" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "limits_override" jsonb;