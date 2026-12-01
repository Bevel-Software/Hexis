CREATE TABLE "draft_review_baselines" (
	"workspace_id" text NOT NULL,
	"path" text NOT NULL,
	"blob_id" text,
	"noted_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "draft_review_baselines_workspace_id_path_pk" PRIMARY KEY("workspace_id","path")
);
--> statement-breakpoint
CREATE TABLE "draft_saves" (
	"workspace_id" text NOT NULL,
	"branch" text NOT NULL,
	"path" text NOT NULL,
	"blob_id" text,
	"mode" text,
	"base_blob_id" text,
	"author_email" text NOT NULL,
	"author_email_bidx" text NOT NULL,
	"author_name" text NOT NULL,
	"saved_at" timestamp DEFAULT now() NOT NULL,
	"save_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"touches_access" boolean DEFAULT false NOT NULL,
	CONSTRAINT "draft_saves_workspace_id_path_pk" PRIMARY KEY("workspace_id","path"),
	CONSTRAINT "draft_saves_content" CHECK (("draft_saves"."blob_id" IS NULL AND "draft_saves"."mode" IS NULL) OR ("draft_saves"."blob_id" IS NOT NULL AND "draft_saves"."mode" IS NOT NULL AND "draft_saves"."mode" IN ('100644', '100755', '120000')))
);
--> statement-breakpoint
CREATE INDEX "draft_saves_by_saved_at" ON "draft_saves" USING btree ("saved_at");