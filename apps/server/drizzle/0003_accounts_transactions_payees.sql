ALTER TABLE "payees" ADD COLUMN "last_category_id" uuid;--> statement-breakpoint
ALTER TABLE "payees" ADD CONSTRAINT "payees_last_category_id_categories_id_fk" FOREIGN KEY ("last_category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payees_budget_name_unique" ON "payees" USING btree ("budget_id",lower("name"));--> statement-breakpoint
CREATE INDEX "transactions_category_id_index" ON "transactions" USING btree ("category_id");