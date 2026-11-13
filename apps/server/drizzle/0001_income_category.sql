CREATE TYPE "public"."category_kind" AS ENUM('regular', 'income');--> statement-breakpoint
ALTER TABLE "categories" ALTER COLUMN "group_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "kind" "category_kind" DEFAULT 'regular' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "categories_one_income_per_budget" ON "categories" USING btree ("budget_id") WHERE "categories"."kind" = 'income';--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_group_matches_kind" CHECK (("categories"."kind" = 'income') = ("categories"."group_id" is null));