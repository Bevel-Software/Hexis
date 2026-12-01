CREATE TABLE "draft_review_baselines" (
	"workspace_id" text NOT NULL,
	"path" text NOT NULL,
	"blob_id" text,
	"noted_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "draft_review_baselines_workspace_id_path_pk" PRIMARY KEY("workspace_id","path")
);
