-- The repository a deployment was set up with says what it is, like every
-- other: on a host (`external`) or kept by Hexis (`managed`). The source
-- `primary` goes (D113). Which of the two it is, its address and its default
-- branch are in the deployment's settings, which SQL cannot read: the server
-- writes them to the row at every start (`ensureFirst`), before anything
-- reads them. `external` here is only a value the new check accepts.
ALTER TABLE "repositories" DROP CONSTRAINT "repositories_source";--> statement-breakpoint
UPDATE "repositories" SET "source" = 'external' WHERE "source" = 'primary';--> statement-breakpoint
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_source" CHECK ("repositories"."source" IN ('managed', 'external'));
