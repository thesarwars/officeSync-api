ALTER TYPE "public"."file_source" ADD VALUE 'project_update';--> statement-breakpoint
ALTER TYPE "public"."file_source" ADD VALUE 'other';--> statement-breakpoint
ALTER TABLE "files" ALTER COLUMN "source" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "project_update_id" uuid;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_project_update_id_project_updates_id_fk" FOREIGN KEY ("project_update_id") REFERENCES "public"."project_updates"("id") ON DELETE set null ON UPDATE no action;