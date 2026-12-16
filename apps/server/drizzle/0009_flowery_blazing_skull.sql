CREATE TABLE "book_translation_preferences" (
	"user_id" uuid NOT NULL,
	"book_id" uuid NOT NULL,
	"mode" varchar(16) DEFAULT 'original' NOT NULL,
	"source_language" varchar(16) DEFAULT 'zh' NOT NULL,
	"target_language" varchar(16) DEFAULT 'en' NOT NULL,
	"cache_version" uuid DEFAULT gen_random_uuid() NOT NULL,
	"storage_driver" varchar(16) DEFAULT 'local' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "book_translation_preferences_user_id_book_id_pk" PRIMARY KEY("user_id","book_id")
);
--> statement-breakpoint
ALTER TABLE "reading_progress" ADD COLUMN "paragraph_index" integer;--> statement-breakpoint
ALTER TABLE "reading_progress" ADD COLUMN "paragraph_offset" integer;--> statement-breakpoint
ALTER TABLE "book_translation_preferences" ADD CONSTRAINT "book_translation_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "book_translation_preferences" ADD CONSTRAINT "book_translation_preferences_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "books"("id") ON DELETE cascade ON UPDATE no action;