DROP TABLE "character_relations";--> statement-breakpoint
DROP TABLE "character_mentions";--> statement-breakpoint
DROP TABLE "character_extracts";--> statement-breakpoint
CREATE TABLE "character_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"book_id" uuid NOT NULL,
	"name" varchar(40) NOT NULL,
	"aliases" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "character_excerpts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"card_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"book_id" uuid NOT NULL,
	"chapter_index" integer NOT NULL,
	"paragraph_index" integer NOT NULL,
	"text" varchar(200) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "character_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"book_id" uuid NOT NULL,
	"from_card_id" uuid NOT NULL,
	"to_card_id" uuid NOT NULL,
	"label" varchar(40) NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"chapter_index" integer NOT NULL,
	"paragraph_index" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "character_cards" ADD CONSTRAINT "character_cards_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_cards" ADD CONSTRAINT "character_cards_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_excerpts" ADD CONSTRAINT "character_excerpts_card_id_character_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."character_cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_excerpts" ADD CONSTRAINT "character_excerpts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_excerpts" ADD CONSTRAINT "character_excerpts_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_links" ADD CONSTRAINT "character_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_links" ADD CONSTRAINT "character_links_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_links" ADD CONSTRAINT "character_links_from_card_id_character_cards_id_fk" FOREIGN KEY ("from_card_id") REFERENCES "public"."character_cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_links" ADD CONSTRAINT "character_links_to_card_id_character_cards_id_fk" FOREIGN KEY ("to_card_id") REFERENCES "public"."character_cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "character_cards_user_book_idx" ON "character_cards" USING btree ("user_id","book_id");--> statement-breakpoint
CREATE UNIQUE INDEX "character_excerpts_card_quote_uidx" ON "character_excerpts" USING btree ("card_id","chapter_index","paragraph_index","text");--> statement-breakpoint
CREATE INDEX "character_excerpts_user_book_pos_idx" ON "character_excerpts" USING btree ("user_id","book_id","chapter_index","paragraph_index");--> statement-breakpoint
CREATE INDEX "character_links_user_book_idx" ON "character_links" USING btree ("user_id","book_id");
