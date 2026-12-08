CREATE SCHEMA "admin";
--> statement-breakpoint
CREATE SCHEMA "user";
--> statement-breakpoint
CREATE SCHEMA "audit";
--> statement-breakpoint
CREATE SCHEMA "idempotency";
--> statement-breakpoint
CREATE TABLE "admin"."admin" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"password" text,
	"avatar_key" text,
	"invite_id" uuid,
	"invite_expires_at" timestamp,
	"invite_revocation_version" integer,
	"pending_email_request_id" uuid,
	"pending_email" text,
	"pending_email_expires_at" timestamp,
	"pending_email_revocation_version" integer,
	"permissions" text[] DEFAULT '{}' NOT NULL,
	"is_banned" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	"session_version" integer DEFAULT 0 NOT NULL,
	"revocation_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "admin_email_unique" UNIQUE("email"),
	CONSTRAINT "admin_pending_email_check" CHECK ((("admin"."admin"."pending_email_request_id" IS NULL AND "admin"."admin"."pending_email" IS NULL AND "admin"."admin"."pending_email_expires_at" IS NULL AND "admin"."admin"."pending_email_revocation_version" IS NULL) OR ("admin"."admin"."pending_email_request_id" IS NOT NULL AND "admin"."admin"."pending_email" IS NOT NULL AND "admin"."admin"."pending_email_expires_at" IS NOT NULL AND "admin"."admin"."pending_email_revocation_version" IS NOT NULL AND "admin"."admin"."pending_email_revocation_version" >= 0 AND "admin"."admin"."password" IS NOT NULL))),
	CONSTRAINT "admin_invitation_check" CHECK ((("admin"."admin"."invite_id" IS NULL AND "admin"."admin"."invite_expires_at" IS NULL AND "admin"."admin"."invite_revocation_version" IS NULL) OR ("admin"."admin"."invite_id" IS NOT NULL AND "admin"."admin"."invite_expires_at" IS NOT NULL AND "admin"."admin"."invite_revocation_version" IS NOT NULL AND "admin"."admin"."password" IS NULL AND "admin"."admin"."invite_revocation_version" >= 0)))
);
--> statement-breakpoint
CREATE TABLE "admin"."email_change_notification" (
	"id" uuid PRIMARY KEY NOT NULL,
	"aggregate_id" uuid NOT NULL,
	"previous_email" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user"."email_change_notification" (
	"id" uuid PRIMARY KEY NOT NULL,
	"aggregate_id" uuid NOT NULL,
	"previous_email" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user"."user" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"password" text NOT NULL,
	"avatar_key" text NOT NULL,
	"activation_id" uuid,
	"activation_expires_at" timestamp,
	"activation_revocation_version" integer,
	"pending_email_request_id" uuid,
	"pending_email" text,
	"pending_email_expires_at" timestamp,
	"pending_email_revocation_version" integer,
	"permissions" text[] DEFAULT '{}' NOT NULL,
	"is_banned" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	"session_version" integer DEFAULT 0 NOT NULL,
	"revocation_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email"),
	CONSTRAINT "user_activation_check" CHECK ((("user"."user"."activation_id" IS NULL AND "user"."user"."activation_expires_at" IS NULL AND "user"."user"."activation_revocation_version" IS NULL) OR ("user"."user"."activation_id" IS NOT NULL AND "user"."user"."activation_expires_at" IS NOT NULL AND "user"."user"."activation_revocation_version" IS NOT NULL AND "user"."user"."activation_revocation_version" >= 0))),
	CONSTRAINT "user_pending_email_check" CHECK ((("user"."user"."pending_email_request_id" IS NULL AND "user"."user"."pending_email" IS NULL AND "user"."user"."pending_email_expires_at" IS NULL AND "user"."user"."pending_email_revocation_version" IS NULL) OR ("user"."user"."pending_email_request_id" IS NOT NULL AND "user"."user"."pending_email" IS NOT NULL AND "user"."user"."pending_email_expires_at" IS NOT NULL AND "user"."user"."pending_email_revocation_version" IS NOT NULL AND "user"."user"."pending_email_revocation_version" >= 0 AND "user"."user"."activation_id" IS NULL)))
);
--> statement-breakpoint
CREATE TABLE "audit"."audit" (
	"id" uuid PRIMARY KEY NOT NULL,
	"action" text NOT NULL,
	"reason" text,
	"detail" jsonb,
	"target_id" uuid,
	"actor_id" uuid,
	"actor_type" text,
	"remote_address" text,
	"route" text,
	"method" text,
	"user_agent" text,
	"trace_id" text,
	"occurred_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "idempotency"."idempotency" (
	"key" uuid PRIMARY KEY NOT NULL,
	"fingerprint" text NOT NULL,
	"replay_result_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "admin_id_live_idx" ON "admin"."admin" USING btree ("id") WHERE deleted_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "admin_root_unique_idx" ON "admin"."admin" USING btree ((1)) WHERE 'admin:root' = ANY(permissions);--> statement-breakpoint
CREATE INDEX "user_id_live_idx" ON "user"."user" USING btree ("id") WHERE deleted_at IS NULL;--> statement-breakpoint
CREATE INDEX "audit_occurred_at_idx" ON "audit"."audit" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "audit_actor_idx" ON "audit"."audit" USING btree ("actor_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "audit_target_idx" ON "audit"."audit" USING btree ("target_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "audit_action_idx" ON "audit"."audit" USING btree ("action","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idempotency_idempotency_created_at_idx" ON "idempotency"."idempotency" USING btree ("created_at");