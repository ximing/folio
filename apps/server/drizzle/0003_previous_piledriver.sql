ALTER TABLE "books" ADD COLUMN "content_fingerprint" varchar(64);--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "prose_shingles" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "sync_job_chapter_failures" ADD COLUMN "is_permanent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "books_user_fingerprint_idx" ON "books" USING btree ("user_id","content_fingerprint");