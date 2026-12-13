ALTER TABLE "change_requests" DROP CONSTRAINT "change_requests_access_request_level_check";--> statement-breakpoint
ALTER TABLE "change_requests" DROP COLUMN "access_request_level";--> statement-breakpoint
ALTER TABLE "change_requests" DROP COLUMN "access_request_note";