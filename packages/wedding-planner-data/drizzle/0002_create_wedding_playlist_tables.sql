CREATE TABLE "wedding_playlist_rate" (
	"key" text PRIMARY KEY NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wedding_playlist_song" (
	"playlist_id" text NOT NULL,
	"id" text NOT NULL,
	"position" integer NOT NULL,
	"details" jsonb NOT NULL,
	CONSTRAINT "wedding_playlist_song_playlist_id_id_pk" PRIMARY KEY("playlist_id","id")
);
--> statement-breakpoint
CREATE TABLE "wedding_playlist_vote" (
	"playlist_id" text NOT NULL,
	"song_id" text NOT NULL,
	"voter_id" text NOT NULL,
	CONSTRAINT "wedding_playlist_vote_playlist_id_song_id_voter_id_pk" PRIMARY KEY("playlist_id","song_id","voter_id")
);
--> statement-breakpoint
CREATE TABLE "wedding_playlist" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"title" text NOT NULL,
	"moments" jsonb NOT NULL,
	"guest_token_hash" text NOT NULL,
	"admin_token_hash" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wedding_playlist_revision_positive" CHECK ("wedding_playlist"."revision" > 0)
);
--> statement-breakpoint
ALTER TABLE "wedding_playlist_song" ADD CONSTRAINT "wedding_playlist_song_playlist_id_wedding_playlist_id_fk" FOREIGN KEY ("playlist_id") REFERENCES "public"."wedding_playlist"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wedding_playlist_vote" ADD CONSTRAINT "wedding_playlist_vote_song_fk" FOREIGN KEY ("playlist_id","song_id") REFERENCES "public"."wedding_playlist_song"("playlist_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wedding_playlist" ADD CONSTRAINT "wedding_playlist_owner_id_wedding_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."wedding_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wedding_playlist_rate_window_idx" ON "wedding_playlist_rate" USING btree ("window_start");--> statement-breakpoint
CREATE INDEX "wedding_playlist_owner_idx" ON "wedding_playlist" USING btree ("owner_id");