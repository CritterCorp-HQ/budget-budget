CREATE TYPE "public"."target_period_unit" AS ENUM('weeks', 'months', 'years');--> statement-breakpoint
CREATE TYPE "public"."target_type" AS ENUM('balance', 'balance_by_date', 'set_aside', 'refill');--> statement-breakpoint
CREATE TABLE "category_targets" (
	"category_id" uuid PRIMARY KEY NOT NULL,
	"type" "target_type" NOT NULL,
	"amount" bigint NOT NULL,
	"target_month" date,
	"period_unit" "target_period_unit",
	"period_count" integer,
	"due_date" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "category_targets_amount_positive" CHECK ("category_targets"."amount" > 0),
	CONSTRAINT "category_targets_fields_match_type" CHECK ((
        ("category_targets"."type" = 'balance' and "category_targets"."target_month" is null and "category_targets"."period_unit" is null and "category_targets"."period_count" is null and "category_targets"."due_date" is null)
        or ("category_targets"."type" = 'balance_by_date' and "category_targets"."target_month" is not null and "category_targets"."period_unit" is null and "category_targets"."period_count" is null and "category_targets"."due_date" is null)
        or ("category_targets"."type" = 'set_aside' and "category_targets"."target_month" is null and "category_targets"."period_unit" is not null and "category_targets"."period_count" >= 1 and "category_targets"."due_date" is not null)
        or ("category_targets"."type" = 'refill' and "category_targets"."target_month" is null and "category_targets"."period_unit" = 'months' and "category_targets"."period_count" >= 1 and "category_targets"."due_date" is not null)
      ))
);
--> statement-breakpoint
ALTER TABLE "category_targets" ADD CONSTRAINT "category_targets_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;