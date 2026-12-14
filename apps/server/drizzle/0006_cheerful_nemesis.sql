ALTER TABLE "books" ADD COLUMN "last_refresh_queued_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD COLUMN "targeted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD COLUMN "auto_refresh" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "sync_jobs" SET "targeted" = true
WHERE "book_id" IS NOT NULL AND "status" IN ('pending', 'running', 'partial_completed', 'failed', 'cancelled', 'skipped');
