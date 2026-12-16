-- Spaces and nodes: content, repositories, the one change queue, and access
-- rules as rows. The new tables come first, then the rows an earlier release
-- left, then what is no longer used.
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
CREATE TABLE "access_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"node_id" uuid NOT NULL,
	"principal_id" uuid NOT NULL,
	"verb" text NOT NULL,
	"deny" boolean DEFAULT false NOT NULL,
	CONSTRAINT "access_grants_verb" CHECK ("access_grants"."verb" IN ('read', 'write', 'download', 'owner'))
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
CREATE TABLE "change_queue" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"repository_id" uuid,
	"branch" text DEFAULT '' NOT NULL,
	"kind" text NOT NULL,
	"cr_number" integer,
	"commits" text,
	"message" text,
	"author_email" text NOT NULL,
	"author_email_bidx" text NOT NULL,
	"author_name" text NOT NULL,
	"made_by_email" text,
	"made_by_email_bidx" text,
	"made_by_name" text,
	"status" text DEFAULT 'waiting' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"commit_sha" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"claimed_at" timestamp,
	"applied_at" timestamp,
	CONSTRAINT "change_queue_kind" CHECK ("change_queue"."kind" IN ('save', 'merge', 'incoming')),
	CONSTRAINT "change_queue_status" CHECK ("change_queue"."status" IN ('waiting', 'applying', 'applied', 'conflict', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "change_queue_items" (
	"queue_id" bigint NOT NULL,
	"seq" integer NOT NULL,
	"operation" text NOT NULL,
	"path" text NOT NULL,
	"new_path" text,
	"node_id" uuid,
	"content" text,
	"blob_id" text,
	"mode" text,
	"base_blob_id" text,
	CONSTRAINT "change_queue_items_queue_id_seq_pk" PRIMARY KEY("queue_id","seq"),
	CONSTRAINT "change_queue_items_operation" CHECK ("change_queue_items"."operation" IN ('write', 'delete', 'move'))
);
--> statement-breakpoint
CREATE TABLE "change_request_mirrors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"change_request_number" integer NOT NULL,
	"repository_id" uuid NOT NULL,
	"host" text NOT NULL,
	"host_id" text,
	"url" text,
	"host_state" text,
	"merge_commit" text,
	"sent_hash" text,
	"last_error" text,
	"last_error_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "change_request_mirrors_host" CHECK ("change_request_mirrors"."host" IN ('github', 'gitlab', 'azure-devops')),
	CONSTRAINT "change_request_mirrors_host_state" CHECK ("change_request_mirrors"."host_state" IS NULL OR "change_request_mirrors"."host_state" IN ('open', 'merged', 'closed'))
);
--> statement-breakpoint
CREATE TABLE "edges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"from_node" uuid NOT NULL,
	"to_node" uuid NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "node_versions" (
	"node_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"name" text NOT NULL,
	"content" text,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"deleted" boolean DEFAULT false NOT NULL,
	"saved_by" uuid,
	"saved_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "node_versions_node_id_version_pk" PRIMARY KEY("node_id","version")
);
--> statement-breakpoint
CREATE TABLE "nodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"public_id" text,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"space_id" uuid,
	"path" text,
	"content" text,
	"blob_id" text,
	"mode" text,
	"storage_url" text,
	"extracted_text" text,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"size_bytes" integer,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"deleted_at" timestamp,
	CONSTRAINT "nodes_path_needs_space" CHECK ("nodes"."path" IS NULL OR "nodes"."space_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "principal_members" (
	"group_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	CONSTRAINT "principal_members_group_id_member_id_pk" PRIMARY KEY("group_id","member_id")
);
--> statement-breakpoint
CREATE TABLE "principals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"name" text,
	"display_name" text,
	"email" text,
	"email_bidx" text,
	"user_id" uuid,
	"node_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "principals_kind" CHECK ("principals"."kind" IN ('person', 'group', 'role', 'agent', 'plugin', 'everyone', 'agents')),
	CONSTRAINT "principals_identity" CHECK (("principals"."kind" = 'person' AND "principals"."email_bidx" IS NOT NULL) OR ("principals"."kind" <> 'person' AND "principals"."name" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "repositories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"source" text NOT NULL,
	"url" text,
	"username" text,
	"credential_sealed" text,
	"default_branch" text NOT NULL,
	"sync_direction" text DEFAULT 'hexis' NOT NULL,
	"cr_mirror" text,
	"last_sync_commit" text,
	"last_sync_at" timestamp,
	"last_sync_error" text,
	"last_sync_error_kind" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "repositories_source" CHECK ("repositories"."source" IN ('managed', 'external')),
	CONSTRAINT "repositories_sync_direction" CHECK ("repositories"."sync_direction" IN ('hexis', 'both')),
	CONSTRAINT "repositories_cr_mirror" CHECK ("repositories"."cr_mirror" IS NULL OR "repositories"."cr_mirror" IN ('github', 'gitlab', 'azure-devops'))
);
--> statement-breakpoint
CREATE TABLE "spaces" (
	"id" uuid PRIMARY KEY NOT NULL,
	"app" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"kind" text DEFAULT 'space' NOT NULL,
	"owner_user_id" uuid,
	"repository_id" uuid,
	"folder" text DEFAULT '' NOT NULL,
	"former_names" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"nodes_commit" text,
	"access_imported_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"created_by" uuid,
	"deleted_at" timestamp,
	CONSTRAINT "spaces_app" CHECK ("spaces"."app" IN ('knowledge', 'skills')),
	CONSTRAINT "spaces_kind" CHECK ("spaces"."kind" IN ('space', 'personal')),
	CONSTRAINT "spaces_personal_has_owner" CHECK ("spaces"."kind" <> 'personal' OR "spaces"."owner_user_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "change_requests" ADD COLUMN "repository_id" uuid;--> statement-breakpoint
ALTER TABLE "access_changes" ADD CONSTRAINT "access_changes_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_requests" ADD CONSTRAINT "access_requests_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_requests" ADD CONSTRAINT "access_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_queue" ADD CONSTRAINT "change_queue_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_queue_items" ADD CONSTRAINT "change_queue_items_queue_id_change_queue_id_fk" FOREIGN KEY ("queue_id") REFERENCES "change_queue"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_queue_items" ADD CONSTRAINT "change_queue_items_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_request_mirrors" ADD CONSTRAINT "change_request_mirrors_change_request_number_change_requests_number_fk" FOREIGN KEY ("change_request_number") REFERENCES "change_requests"("number") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_request_mirrors" ADD CONSTRAINT "change_request_mirrors_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edges" ADD CONSTRAINT "edges_from_node_nodes_id_fk" FOREIGN KEY ("from_node") REFERENCES "nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edges" ADD CONSTRAINT "edges_to_node_nodes_id_fk" FOREIGN KEY ("to_node") REFERENCES "nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "node_versions" ADD CONSTRAINT "node_versions_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "node_versions" ADD CONSTRAINT "node_versions_saved_by_users_id_fk" FOREIGN KEY ("saved_by") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nodes" ADD CONSTRAINT "nodes_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nodes" ADD CONSTRAINT "nodes_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "principal_members" ADD CONSTRAINT "principal_members_group_id_principals_id_fk" FOREIGN KEY ("group_id") REFERENCES "principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "principal_members" ADD CONSTRAINT "principal_members_member_id_principals_id_fk" FOREIGN KEY ("member_id") REFERENCES "principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "principals" ADD CONSTRAINT "principals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "principals" ADD CONSTRAINT "principals_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spaces" ADD CONSTRAINT "spaces_id_nodes_id_fk" FOREIGN KEY ("id") REFERENCES "nodes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spaces" ADD CONSTRAINT "spaces_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spaces" ADD CONSTRAINT "spaces_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spaces" ADD CONSTRAINT "spaces_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_changes_by_node" ON "access_changes" USING btree ("node_id","at");--> statement-breakpoint
CREATE INDEX "access_changes_by_at" ON "access_changes" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "access_grants_unq" ON "access_grants" USING btree ("node_id","principal_id","verb","deny");--> statement-breakpoint
CREATE INDEX "access_grants_by_principal" ON "access_grants" USING btree ("principal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "access_requests_pending_unq" ON "access_requests" USING btree ("requester_email_bidx","node_id","verb") WHERE "access_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "access_requests_by_node" ON "access_requests" USING btree ("node_id","status");--> statement-breakpoint
CREATE INDEX "change_queue_by_workspace" ON "change_queue" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE INDEX "change_queue_by_status" ON "change_queue" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "change_request_mirrors_number_unq" ON "change_request_mirrors" USING btree ("change_request_number");--> statement-breakpoint
CREATE INDEX "change_request_mirrors_by_repository" ON "change_request_mirrors" USING btree ("repository_id");--> statement-breakpoint
CREATE UNIQUE INDEX "edges_from_to_kind_unq" ON "edges" USING btree ("from_node","to_node","kind");--> statement-breakpoint
CREATE INDEX "edges_by_target" ON "edges" USING btree ("to_node","kind");--> statement-breakpoint
CREATE INDEX "node_versions_by_saved_at" ON "node_versions" USING btree ("saved_at");--> statement-breakpoint
CREATE UNIQUE INDEX "nodes_space_path_unq" ON "nodes" USING btree ("space_id","path") WHERE "nodes"."deleted_at" IS NULL AND "nodes"."path" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "nodes_public_id_unq" ON "nodes" USING btree ("public_id") WHERE "nodes"."deleted_at" IS NULL AND "nodes"."public_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "nodes_by_space_path" ON "nodes" USING btree ("space_id","path" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "nodes_by_kind" ON "nodes" USING btree ("kind");--> statement-breakpoint
CREATE INDEX "nodes_by_former_id" ON "nodes" USING gin (("meta" -> 'formerIds'));--> statement-breakpoint
CREATE INDEX "principal_members_by_member" ON "principal_members" USING btree ("member_id");--> statement-breakpoint
CREATE UNIQUE INDEX "principals_kind_name_unq" ON "principals" USING btree ("kind","name") WHERE "principals"."name" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "principals_person_bidx_unq" ON "principals" USING btree ("email_bidx") WHERE "principals"."kind" = 'person';--> statement-breakpoint
CREATE INDEX "principals_by_node" ON "principals" USING btree ("node_id");--> statement-breakpoint
CREATE UNIQUE INDEX "repositories_key_unq" ON "repositories" USING btree ("key");--> statement-breakpoint
CREATE UNIQUE INDEX "spaces_name_unq" ON "spaces" USING btree (lower("name")) WHERE "spaces"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "spaces_personal_unq" ON "spaces" USING btree ("owner_user_id","app") WHERE "spaces"."kind" = 'personal' AND "spaces"."deleted_at" IS NULL;--> statement-breakpoint
ALTER TABLE "change_requests" DROP CONSTRAINT "change_requests_access_request_level_check";--> statement-breakpoint
ALTER TABLE "change_requests" DROP COLUMN "access_request_level";--> statement-breakpoint
ALTER TABLE "change_requests" DROP COLUMN "access_request_note";--> statement-breakpoint
ALTER TABLE "file_locks" DROP CONSTRAINT "file_locks_mode";--> statement-breakpoint
ALTER TABLE "file_locks" DROP COLUMN "mode";--> statement-breakpoint
-- Every stored branch names its repository (D105): `~<key>~<git branch>`.
-- Names written before that are branches of the repository the deployment
-- was set up with, whose key is `primary`. A workspace id is the URL-encoded
-- reference, and `~` is not encoded, so an id takes the same prefix. Git
-- allows no `~` in a branch name, so a name that has the prefix is left alone.
UPDATE "change_requests" SET "source_branch" = '~primary~' || "source_branch" WHERE "source_branch" NOT LIKE '~%';--> statement-breakpoint
UPDATE "change_requests" SET "target_branch" = '~primary~' || "target_branch" WHERE "target_branch" NOT LIKE '~%';--> statement-breakpoint
UPDATE "file_locks" SET "workspace_id" = '~primary~' || "workspace_id", "branch" = '~primary~' || "branch" WHERE "workspace_id" NOT LIKE '~%';--> statement-breakpoint
UPDATE "draft_review_baselines" SET "workspace_id" = '~primary~' || "workspace_id" WHERE "workspace_id" NOT LIKE '~%';--> statement-breakpoint
UPDATE "draft_saves" SET "workspace_id" = '~primary~' || "workspace_id", "branch" = '~primary~' || "branch" WHERE "workspace_id" NOT LIKE '~%';--> statement-breakpoint
-- A draft's saves that are not in a commit yet become entries of the one
-- change queue (plan D35): one entry per save, in the order they were saved,
-- with the save's one file as its item. `draft_saves` then goes.
--
-- The author columns are copied as they are stored: a sealed value and a
-- blind index are made with the deployment's keys, not with the column, so
-- they read the same in `change_queue`.
--
-- An entry is told from its save by `message`, which carries the save's path
-- while these statements run and is cleared after. A save's entry has no
-- message of its own: the bundler writes the commit's.
INSERT INTO "change_queue" ("workspace_id", "branch", "kind", "message", "author_email", "author_email_bidx", "author_name", "made_by_email", "made_by_email_bidx", "made_by_name", "status", "created_at")
SELECT "workspace_id", "branch", 'save', "path", "author_email", "author_email_bidx", "author_name", "made_by_email", "made_by_email_bidx", "made_by_name", 'waiting', "saved_at"
FROM "draft_saves"
ORDER BY "saved_at", "workspace_id", "path";--> statement-breakpoint
INSERT INTO "change_queue_items" ("queue_id", "seq", "operation", "path", "blob_id", "mode", "base_blob_id")
SELECT q."id", 0, CASE WHEN s."blob_id" IS NULL THEN 'delete' ELSE 'write' END, s."path", s."blob_id", s."mode", s."base_blob_id"
FROM "draft_saves" s
JOIN "change_queue" q ON q."workspace_id" = s."workspace_id" AND q."message" = s."path";--> statement-breakpoint
UPDATE "change_queue" SET "message" = NULL;--> statement-breakpoint
DROP TABLE "draft_saves" CASCADE;--> statement-breakpoint
-- The commit queue of saves on a checked-out branch goes (plan D35). A file
-- an earlier release saved into a working copy and had not committed yet is
-- committed at the next start, from the working copy itself
-- (`foldInDraftWorkingCopies`), so no row here is needed to find it.
DROP TABLE "pending_commits" CASCADE;--> statement-breakpoint
DROP TABLE "access_head_seeds" CASCADE;--> statement-breakpoint
DROP TABLE "plugin_join_requests" CASCADE;
