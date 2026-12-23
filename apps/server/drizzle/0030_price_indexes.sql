CREATE TABLE "price_index" (
	"code" text NOT NULL,
	"month" date NOT NULL,
	"value" double precision NOT NULL,
	CONSTRAINT "price_index_code_month_pk" PRIMARY KEY("code","month")
);
--> statement-breakpoint
CREATE TABLE "price_overview" (
	"code" text NOT NULL,
	"frequency" text NOT NULL,
	"latest_month" date NOT NULL,
	CONSTRAINT "price_overview_code_frequency_pk" PRIMARY KEY("code","frequency")
);
--> statement-breakpoint
CREATE TABLE "price_series" (
	"code" text PRIMARY KEY NOT NULL,
	"frequency" text,
	"fetched_at" timestamp with time zone,
	"failed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "budget_settings" ADD COLUMN "inflation_region" text;--> statement-breakpoint
ALTER TABLE "price_index" ADD CONSTRAINT "price_index_code_price_series_code_fk" FOREIGN KEY ("code") REFERENCES "public"."price_series"("code") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Budgets in euro start with Germany (BB-62).
UPDATE "budget_settings" SET "inflation_region" = 'DEU' WHERE "currency" = 'EUR';
