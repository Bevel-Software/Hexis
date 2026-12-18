-- A personal space is stored under a neutral name: its owner's name is not
-- written to the database. The app shows the owner's name from their account.
-- A personal space made before this carries the name; it is renamed here, and
-- the copies of that name go with it.
UPDATE "spaces"
SET "name" = CASE "app" WHEN 'knowledge' THEN 'Personal Knowledge ' ELSE 'Personal Skills and Tools ' END || substr(md5("id"::text), 1, 6),
    "former_names" = '[]'::jsonb
WHERE "kind" = 'personal';
--> statement-breakpoint
UPDATE "nodes" SET "name" = s."name" FROM "spaces" s WHERE "nodes"."id" = s."id" AND s."kind" = 'personal';
--> statement-breakpoint
UPDATE "node_versions" v SET "name" = s."name" FROM "spaces" s WHERE v."node_id" = s."id" AND s."kind" = 'personal';
--> statement-breakpoint
UPDATE "access_changes" c
SET "node_label" = NULL
FROM "nodes" n, "spaces" s
WHERE c."node_id" = n."id" AND s."kind" = 'personal' AND (n."id" = s."id" OR n."space_id" = s."id");
