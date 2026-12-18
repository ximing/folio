CREATE TABLE "character_extracts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"book_id" uuid NOT NULL,
	"chapter_index" integer NOT NULL,
	"paragraph_start" integer NOT NULL,
	"paragraph_end" integer NOT NULL,
	"content_sha256" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "character_mentions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"extract_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"book_id" uuid NOT NULL,
	"chapter_index" integer NOT NULL,
	"paragraph_index" integer NOT NULL,
	"name" varchar(40) NOT NULL,
	"aliases" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"excerpts" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "character_relations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"extract_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"book_id" uuid NOT NULL,
	"chapter_index" integer NOT NULL,
	"paragraph_index" integer NOT NULL,
	"from_name" varchar(40) NOT NULL,
	"to_name" varchar(40) NOT NULL,
	"label" varchar(40) NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"excerpt" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reading_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"book_id" uuid NOT NULL,
	"client_event_id" varchar(36) NOT NULL,
	"dedup_key" varchar(64) NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone NOT NULL,
	"time_zone" varchar(64) NOT NULL,
	"local_date" varchar(10) NOT NULL,
	"active_seconds" integer NOT NULL,
	"chapter_index" integer NOT NULL,
	"paragraph_index" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "character_extracts" ADD CONSTRAINT "character_extracts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_extracts" ADD CONSTRAINT "character_extracts_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_mentions" ADD CONSTRAINT "character_mentions_extract_id_character_extracts_id_fk" FOREIGN KEY ("extract_id") REFERENCES "public"."character_extracts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_mentions" ADD CONSTRAINT "character_mentions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_mentions" ADD CONSTRAINT "character_mentions_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_relations" ADD CONSTRAINT "character_relations_extract_id_character_extracts_id_fk" FOREIGN KEY ("extract_id") REFERENCES "public"."character_extracts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_relations" ADD CONSTRAINT "character_relations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_relations" ADD CONSTRAINT "character_relations_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reading_sessions" ADD CONSTRAINT "reading_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reading_sessions" ADD CONSTRAINT "reading_sessions_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "character_extracts_span_uidx" ON "character_extracts" USING btree ("user_id","book_id","chapter_index","paragraph_start","paragraph_end","content_sha256");--> statement-breakpoint
CREATE INDEX "character_extracts_user_book_idx" ON "character_extracts" USING btree ("user_id","book_id","chapter_index");--> statement-breakpoint
CREATE INDEX "character_mentions_user_book_pos_idx" ON "character_mentions" USING btree ("user_id","book_id","chapter_index","paragraph_index");--> statement-breakpoint
CREATE INDEX "character_relations_user_book_pos_idx" ON "character_relations" USING btree ("user_id","book_id","chapter_index","paragraph_index");--> statement-breakpoint
CREATE UNIQUE INDEX "reading_sessions_user_dedup_uidx" ON "reading_sessions" USING btree ("user_id","dedup_key");--> statement-breakpoint
CREATE INDEX "reading_sessions_user_day_idx" ON "reading_sessions" USING btree ("user_id","local_date");--> statement-breakpoint
CREATE INDEX "reading_sessions_user_book_day_idx" ON "reading_sessions" USING btree ("user_id","book_id","local_date");