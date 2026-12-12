CREATE TABLE "catalog_crawl_states" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"source_id" varchar(64) NOT NULL,
	"source_name" varchar(120),
	"feed_key" varchar(64) NOT NULL,
	"label" varchar(120) NOT NULL,
	"tier" integer DEFAULT 2 NOT NULL,
	"start_url" varchar(1000) NOT NULL,
	"current_url" varchar(1000),
	"pages_crawled" integer DEFAULT 0 NOT NULL,
	"entries_discovered" integer DEFAULT 0 NOT NULL,
	"new_entries_count" integer DEFAULT 0 NOT NULL,
	"status" varchar(24) DEFAULT 'active' NOT NULL,
	"auto_enqueue" boolean DEFAULT true NOT NULL,
	"last_error" text,
	"last_crawled_at" timestamp with time zone,
	"next_crawl_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "catalog_entries" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"source_id" varchar(64) NOT NULL,
	"source_name" varchar(120),
	"feed_key" varchar(64) NOT NULL,
	"tier" integer DEFAULT 2 NOT NULL,
	"source_url" varchar(1000) NOT NULL,
	"title" varchar(200) NOT NULL,
	"author" varchar(120) DEFAULT '' NOT NULL,
	"norm_title" varchar(200) NOT NULL,
	"norm_author" varchar(120) DEFAULT '' NOT NULL,
	"raw_category" varchar(64),
	"category" varchar(32),
	"serial_status" varchar(16) DEFAULT 'unknown' NOT NULL,
	"latest_chapter" varchar(255),
	"rank_position" integer DEFAULT 0 NOT NULL,
	"status" varchar(24) DEFAULT 'discovered' NOT NULL,
	"linked_book_id" uuid,
	"last_job_id" uuid,
	"discovered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "catalog_crawl_states" ADD CONSTRAINT "catalog_crawl_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_entries" ADD CONSTRAINT "catalog_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_entries" ADD CONSTRAINT "catalog_entries_linked_book_id_books_id_fk" FOREIGN KEY ("linked_book_id") REFERENCES "public"."books"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_entries" ADD CONSTRAINT "catalog_entries_last_job_id_sync_jobs_id_fk" FOREIGN KEY ("last_job_id") REFERENCES "public"."sync_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_crawl_states_user_source_feed_uidx" ON "catalog_crawl_states" USING btree ("user_id","source_id","feed_key");--> statement-breakpoint
CREATE INDEX "catalog_crawl_states_status_next_idx" ON "catalog_crawl_states" USING btree ("status","next_crawl_at");--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_entries_user_source_url_uidx" ON "catalog_entries" USING btree ("user_id","source_url");--> statement-breakpoint
CREATE INDEX "catalog_entries_user_norm_idx" ON "catalog_entries" USING btree ("user_id","norm_title","norm_author");--> statement-breakpoint
CREATE INDEX "catalog_entries_user_pick_idx" ON "catalog_entries" USING btree ("user_id","source_id","status","tier","rank_position");