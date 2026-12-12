CREATE TABLE "book_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"book_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"source_id" varchar(64),
	"source_name" varchar(120),
	"source_url" varchar(1000) NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"last_chapter_count" integer,
	"last_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sync_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" varchar(120),
	"total_items" integer DEFAULT 0 NOT NULL,
	"unresolved_items_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sync_job_chapter_failures" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"job_id" uuid NOT NULL,
	"book_id" uuid,
	"user_id" uuid NOT NULL,
	"chapter_index" integer NOT NULL,
	"chapter_title" varchar(255) NOT NULL,
	"chapter_url" varchar(1000) NOT NULL,
	"error_message" text NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "category" varchar(32);--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "raw_category" varchar(64);--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "category_locked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "serial_status" varchar(16) DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "norm_title" varchar(200) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "norm_author" varchar(120) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "missing_chapter_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD COLUMN "batch_id" uuid;--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD COLUMN "category" varchar(32);--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD COLUMN "duplicate_policy" varchar(24) DEFAULT 'upgrade_if_better' NOT NULL;--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD COLUMN "attempt_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD COLUMN "max_retries" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD COLUMN "next_retry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD COLUMN "error_code" varchar(32);--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD COLUMN "error_snippet" text;--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD COLUMN "skipped_reason" text;--> statement-breakpoint
ALTER TABLE "book_sources" ADD CONSTRAINT "book_sources_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "book_sources" ADD CONSTRAINT "book_sources_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_batches" ADD CONSTRAINT "sync_batches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_job_chapter_failures" ADD CONSTRAINT "sync_job_chapter_failures_job_id_sync_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."sync_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_job_chapter_failures" ADD CONSTRAINT "sync_job_chapter_failures_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_job_chapter_failures" ADD CONSTRAINT "sync_job_chapter_failures_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "book_sources_user_url_uidx" ON "book_sources" USING btree ("user_id","source_url");--> statement-breakpoint
CREATE INDEX "book_sources_book_id_idx" ON "book_sources" USING btree ("book_id");--> statement-breakpoint
CREATE INDEX "sync_batches_user_created_idx" ON "sync_batches" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "sync_job_chapter_failures_job_idx_uidx" ON "sync_job_chapter_failures" USING btree ("job_id","chapter_index");--> statement-breakpoint
CREATE INDEX "sync_job_chapter_failures_book_idx" ON "sync_job_chapter_failures" USING btree ("book_id","resolved_at");--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD CONSTRAINT "sync_jobs_batch_id_sync_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."sync_batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "books_user_category_idx" ON "books" USING btree ("user_id","category");--> statement-breakpoint
CREATE INDEX "books_user_norm_identity_idx" ON "books" USING btree ("user_id","norm_title","norm_author");--> statement-breakpoint
CREATE INDEX "sync_jobs_batch_id_idx" ON "sync_jobs" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "sync_jobs_status_retry_idx" ON "sync_jobs" USING btree ("status","next_retry_at","created_at");
--> statement-breakpoint
UPDATE "books"
SET
	"norm_title" = lower(regexp_replace("title", '[《》\s]+', '', 'g')),
	"norm_author" = lower(regexp_replace("author", '\s+', '', 'g'))
WHERE "norm_title" = '';
--> statement-breakpoint
INSERT INTO "book_sources" ("book_id", "user_id", "source_id", "source_url", "is_primary", "last_chapter_count", "last_synced_at")
SELECT "id", "user_id", "source_id", "source_url", true, "chapter_count", "last_synced_at"
FROM "books"
WHERE "source_url" IS NOT NULL AND "source_url" <> ''
ON CONFLICT ("user_id", "source_url") DO NOTHING;
