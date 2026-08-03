CREATE TABLE "backoffice_users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"full_name" text NOT NULL,
	"role" text NOT NULL,
	"mfa_enabled" boolean DEFAULT false NOT NULL,
	"mfa_secret" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_login_at" timestamp with time zone,
	"last_login_ip" text,
	"failed_login_attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"password_updated_at" timestamp with time zone,
	"must_change_password" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "backoffice_audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_backoffice_user_id" uuid NOT NULL,
	"tenant_id" uuid,
	"action" text NOT NULL,
	"entity_type" text,
	"entity_id" uuid,
	"route" text,
	"context" jsonb,
	"ip" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "backoffice_audit_logs" ADD CONSTRAINT "backoffice_audit_logs_actor_backoffice_user_id_backoffice_users_id_fk" FOREIGN KEY ("actor_backoffice_user_id") REFERENCES "public"."backoffice_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backoffice_audit_logs" ADD CONSTRAINT "backoffice_audit_logs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "backoffice_users_email_unique" ON "backoffice_users" USING btree ("email");--> statement-breakpoint
CREATE INDEX "backoffice_users_role_idx" ON "backoffice_users" USING btree ("role");--> statement-breakpoint
CREATE INDEX "backoffice_users_active_idx" ON "backoffice_users" USING btree ("is_active") WHERE is_active = true;--> statement-breakpoint
CREATE INDEX "backoffice_audit_logs_actor_created_idx" ON "backoffice_audit_logs" USING btree ("actor_backoffice_user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "backoffice_audit_logs_tenant_created_idx" ON "backoffice_audit_logs" USING btree ("tenant_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "backoffice_audit_logs_action_idx" ON "backoffice_audit_logs" USING btree ("action");--> statement-breakpoint
CREATE INDEX "billing_history_occurred_at_idx" ON "billing_history" USING btree ("occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "billing_history_event_type_idx" ON "billing_history" USING btree ("event_type");--> statement-breakpoint
CREATE INDEX "billing_history_tenant_occurred_idx" ON "billing_history" USING btree ("tenant_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "invoices_tenant_created_idx" ON "invoices" USING btree ("tenant_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "subscriptions_status_idx" ON "subscriptions" USING btree ("status");