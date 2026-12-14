CREATE TABLE "book_blob_cleanup" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"book_id" uuid NOT NULL,
	"storage_driver" varchar(16) NOT NULL,
	"file_rel_path" varchar(512) NOT NULL,
	"run_after" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "storage_driver" varchar(16) DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "storage_encoding" varchar(16) DEFAULT 'plain' NOT NULL;--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "stored_size_bytes" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "book_blob_cleanup_run_after_idx" ON "book_blob_cleanup" USING btree ("run_after");