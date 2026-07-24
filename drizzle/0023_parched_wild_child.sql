CREATE TYPE "public"."guest_access_level" AS ENUM('read');--> statement-breakpoint
CREATE TYPE "public"."guest_auth_purpose" AS ENUM('login');--> statement-breakpoint
ALTER TABLE "guest_project_access" ALTER COLUMN "granted_by" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "guest_auth_tokens" ADD COLUMN "purpose" "guest_auth_purpose" DEFAULT 'login' NOT NULL;--> statement-breakpoint
ALTER TABLE "guest_project_access" ADD COLUMN "access" "guest_access_level" DEFAULT 'read' NOT NULL;