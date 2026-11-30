CREATE TABLE "shared_state" (
	"store" text NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"expires_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_state_store_key_pk" PRIMARY KEY("store","key")
);
--> statement-breakpoint
CREATE INDEX "shared_state_expires_at_idx" ON "shared_state" USING btree ("expires_at");