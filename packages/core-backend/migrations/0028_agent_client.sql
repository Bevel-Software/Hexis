ALTER TABLE "agent_connections" ADD COLUMN "last_client_name" text;--> statement-breakpoint
ALTER TABLE "agent_connections" ADD COLUMN "last_client_version" text;--> statement-breakpoint
ALTER TABLE "agent_events" ADD COLUMN "client_name" text;--> statement-breakpoint
ALTER TABLE "agent_events" ADD COLUMN "client_version" text;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "last_client_name" text;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "last_client_version" text;