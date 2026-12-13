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
ALTER TABLE "change_request_mirrors" ADD CONSTRAINT "change_request_mirrors_change_request_number_change_requests_number_fk" FOREIGN KEY ("change_request_number") REFERENCES "change_requests"("number") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_request_mirrors" ADD CONSTRAINT "change_request_mirrors_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "change_request_mirrors_number_unq" ON "change_request_mirrors" USING btree ("change_request_number");--> statement-breakpoint
CREATE INDEX "change_request_mirrors_by_repository" ON "change_request_mirrors" USING btree ("repository_id");