-- Every stored branch names its repository (D105): `~<key>~<git branch>`.
-- Names written before that are branches of the repository the deployment
-- was set up with, whose key is `primary`. A workspace id is the URL-encoded
-- reference, and `~` is not encoded, so an id takes the same prefix.
-- Guarded by `NOT LIKE '~%'`: git allows no `~` in a branch name, so a row
-- that has the prefix already is never given a second one.
UPDATE "change_requests" SET "source_branch" = '~primary~' || "source_branch" WHERE "source_branch" NOT LIKE '~%';--> statement-breakpoint
UPDATE "change_requests" SET "target_branch" = '~primary~' || "target_branch" WHERE "target_branch" NOT LIKE '~%';--> statement-breakpoint
UPDATE "file_locks" SET "workspace_id" = '~primary~' || "workspace_id", "branch" = '~primary~' || "branch" WHERE "workspace_id" NOT LIKE '~%';--> statement-breakpoint
UPDATE "pending_commits" SET "workspace_id" = '~primary~' || "workspace_id", "branch" = '~primary~' || "branch" WHERE "workspace_id" NOT LIKE '~%';--> statement-breakpoint
UPDATE "draft_review_baselines" SET "workspace_id" = '~primary~' || "workspace_id" WHERE "workspace_id" NOT LIKE '~%';--> statement-breakpoint
UPDATE "draft_saves" SET "workspace_id" = '~primary~' || "workspace_id", "branch" = '~primary~' || "branch" WHERE "workspace_id" NOT LIKE '~%';--> statement-breakpoint
-- A queue entry's branch is empty when the entry is not about one.
UPDATE "change_queue" SET "workspace_id" = '~primary~' || "workspace_id" WHERE "workspace_id" NOT LIKE '~%';--> statement-breakpoint
UPDATE "change_queue" SET "branch" = '~primary~' || "branch" WHERE "branch" <> '' AND "branch" NOT LIKE '~%';
