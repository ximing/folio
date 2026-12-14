ALTER TABLE "books" ADD COLUMN "last_repair_queued_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD COLUMN "repair_missing" boolean DEFAULT false NOT NULL;