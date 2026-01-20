ALTER TABLE "project_label_toggles" DROP CONSTRAINT "project_label_toggles_toggled_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "task_label_toggles" DROP CONSTRAINT "task_label_toggles_toggled_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "project_label_toggles" ADD COLUMN "active_from" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "project_label_toggles" ADD COLUMN "active_to" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "project_label_toggles" ADD COLUMN "activated_by" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "project_label_toggles" ADD COLUMN "deactivated_by" uuid;--> statement-breakpoint
ALTER TABLE "task_label_toggles" ADD COLUMN "active_from" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "task_label_toggles" ADD COLUMN "active_to" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "task_label_toggles" ADD COLUMN "activated_by" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "task_label_toggles" ADD COLUMN "deactivated_by" uuid;--> statement-breakpoint
ALTER TABLE "project_label_toggles" ADD CONSTRAINT "project_label_toggles_activated_by_users_id_fk" FOREIGN KEY ("activated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_label_toggles" ADD CONSTRAINT "project_label_toggles_deactivated_by_users_id_fk" FOREIGN KEY ("deactivated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_label_toggles" ADD CONSTRAINT "task_label_toggles_activated_by_users_id_fk" FOREIGN KEY ("activated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_label_toggles" ADD CONSTRAINT "task_label_toggles_deactivated_by_users_id_fk" FOREIGN KEY ("deactivated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_label_toggles" DROP COLUMN "toggled_at";--> statement-breakpoint
ALTER TABLE "project_label_toggles" DROP COLUMN "toggled_by";--> statement-breakpoint
ALTER TABLE "task_label_toggles" DROP COLUMN "toggled_at";--> statement-breakpoint
ALTER TABLE "task_label_toggles" DROP COLUMN "toggled_by";