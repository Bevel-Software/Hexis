CREATE TABLE "access_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp DEFAULT now() NOT NULL,
	"actor_user_id" uuid,
	"actor_bot" text,
	"node_id" uuid,
	"node_label" text,
	"principal_id" uuid,
	"principal_kind" text NOT NULL,
	"principal_name" text,
	"principal_email" text,
	"principal_email_bidx" text,
	"action" text NOT NULL,
	"verb" text,
	"before" jsonb NOT NULL,
	"after" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "access_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"requester_email" text NOT NULL,
	"requester_email_bidx" text NOT NULL,
	"requester_name" text NOT NULL,
	"node_id" uuid NOT NULL,
	"verb" text NOT NULL,
	"note" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "access_requests_verb" CHECK ("access_requests"."verb" IN ('read', 'write', 'download', 'owner')),
	CONSTRAINT "access_requests_status" CHECK ("access_requests"."status" IN ('pending', 'approved', 'declined'))
);
--> statement-breakpoint
ALTER TABLE "access_head_seeds" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "plugin_join_requests" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "access_head_seeds" CASCADE;--> statement-breakpoint
DROP TABLE "plugin_join_requests" CASCADE;--> statement-breakpoint
ALTER TABLE "access_grants" DROP CONSTRAINT "access_grants_source_node_id_nodes_id_fk";
--> statement-breakpoint
ALTER TABLE "principals" ADD COLUMN "display_name" text;--> statement-breakpoint
ALTER TABLE "principals" ADD COLUMN "node_id" uuid;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "access_imported_at" timestamp;--> statement-breakpoint
ALTER TABLE "access_changes" ADD CONSTRAINT "access_changes_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_requests" ADD CONSTRAINT "access_requests_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_requests" ADD CONSTRAINT "access_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "principals" ADD CONSTRAINT "principals_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_changes_by_node" ON "access_changes" USING btree ("node_id","at");--> statement-breakpoint
CREATE INDEX "access_changes_by_at" ON "access_changes" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "access_requests_pending_unq" ON "access_requests" USING btree ("requester_email_bidx","node_id","verb") WHERE "access_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "access_requests_by_node" ON "access_requests" USING btree ("node_id","status");--> statement-breakpoint
CREATE INDEX "principals_by_node" ON "principals" USING btree ("node_id");--> statement-breakpoint
ALTER TABLE "access_grants" DROP COLUMN "source_node_id";--> statement-breakpoint
ALTER TABLE "draft_saves" DROP COLUMN "touches_access";
