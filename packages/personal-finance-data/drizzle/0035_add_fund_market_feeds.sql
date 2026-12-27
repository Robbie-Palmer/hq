CREATE TABLE "fund_price" (
	"isin" text NOT NULL,
	"date" date NOT NULL,
	"price" numeric(16, 8) NOT NULL,
	CONSTRAINT "fund_price_isin_date_pk" PRIMARY KEY("isin","date"),
	CONSTRAINT "fund_price_positive" CHECK ("fund_price"."price" > 0)
);
--> statement-breakpoint
CREATE TABLE "fund_refresh" (
	"isin" text NOT NULL,
	"feed" text NOT NULL,
	"retry_at" timestamp with time zone NOT NULL,
	"state" text NOT NULL,
	CONSTRAINT "fund_refresh_isin_feed_pk" PRIMARY KEY("isin","feed")
);
--> statement-breakpoint
CREATE TABLE "fund_weight" (
	"isin" text NOT NULL,
	"date" date NOT NULL,
	"dimension" text NOT NULL,
	"ordinal" integer NOT NULL,
	"label" text NOT NULL,
	"weight" numeric(12, 10) NOT NULL,
	CONSTRAINT "fund_weight_isin_date_ordinal_pk" PRIMARY KEY("isin","date","ordinal"),
	CONSTRAINT "fund_weight_fraction" CHECK ("fund_weight"."weight" > 0 and "fund_weight"."weight" <= 1)
);
