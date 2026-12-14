-- A draft's saves that are not in a commit yet become entries of the one
-- change queue (plan D35): one entry per save, in the order they were saved,
-- with the save's one file as its item. `draft_saves` then goes.
--
-- The author columns are copied as they are stored: a sealed value and a
-- blind index are made with the deployment's keys, not with the column, so
-- they read the same in `change_queue`.
--
-- An entry is told from its save by `message`, which carries the save's
-- workspace and path while the two statements run and is cleared after. A
-- save's entry has no message of its own: the bundler writes the commit's.
INSERT INTO "change_queue" ("workspace_id", "branch", "kind", "message", "author_email", "author_email_bidx", "author_name", "made_by_email", "made_by_email_bidx", "made_by_name", "status", "created_at")
SELECT "workspace_id", "branch", 'save', 'draft_saves:' || "path", "author_email", "author_email_bidx", "author_name", "made_by_email", "made_by_email_bidx", "made_by_name", 'waiting', "saved_at"
FROM "draft_saves"
ORDER BY "saved_at", "workspace_id", "path";--> statement-breakpoint
INSERT INTO "change_queue_items" ("queue_id", "seq", "operation", "path", "blob_id", "mode", "base_blob_id")
SELECT q."id", 0, CASE WHEN s."blob_id" IS NULL THEN 'delete' ELSE 'write' END, s."path", s."blob_id", s."mode", s."base_blob_id"
FROM "draft_saves" s
JOIN "change_queue" q ON q."workspace_id" = s."workspace_id" AND q."kind" = 'save' AND q."status" = 'waiting' AND q."message" = 'draft_saves:' || s."path";--> statement-breakpoint
UPDATE "change_queue" SET "message" = NULL WHERE "kind" = 'save' AND "message" LIKE 'draft_saves:%';--> statement-breakpoint
DROP TABLE "draft_saves" CASCADE;
