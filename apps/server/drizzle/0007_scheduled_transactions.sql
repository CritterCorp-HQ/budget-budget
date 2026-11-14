CREATE TYPE "public"."schedule_unit" AS ENUM('once', 'day', 'week', 'month', 'year');--> statement-breakpoint
CREATE TABLE "scheduled_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"budget_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"transfer_account_id" uuid,
	"next_date" date NOT NULL,
	"anchor_date" date NOT NULL,
	"frequency_unit" "schedule_unit" NOT NULL,
	"frequency_interval" integer DEFAULT 1 NOT NULL,
	"end_date" date,
	"amount" bigint NOT NULL,
	"payee_id" uuid,
	"category_id" uuid,
	"memo" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scheduled_transactions_interval_check" CHECK ("scheduled_transactions"."frequency_interval" >= 1),
	CONSTRAINT "scheduled_transactions_transfer_check" CHECK ("scheduled_transactions"."transfer_account_id" is null or ("scheduled_transactions"."transfer_account_id" <> "scheduled_transactions"."account_id" and "scheduled_transactions"."payee_id" is null))
);
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "from_schedule" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "scheduled_transactions" ADD CONSTRAINT "scheduled_transactions_budget_id_budgets_id_fk" FOREIGN KEY ("budget_id") REFERENCES "public"."budgets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_transactions" ADD CONSTRAINT "scheduled_transactions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_transactions" ADD CONSTRAINT "scheduled_transactions_transfer_account_id_accounts_id_fk" FOREIGN KEY ("transfer_account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_transactions" ADD CONSTRAINT "scheduled_transactions_payee_id_payees_id_fk" FOREIGN KEY ("payee_id") REFERENCES "public"."payees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_transactions" ADD CONSTRAINT "scheduled_transactions_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scheduled_transactions_budget_id_index" ON "scheduled_transactions" USING btree ("budget_id");--> statement-breakpoint
CREATE INDEX "scheduled_transactions_account_id_next_date_index" ON "scheduled_transactions" USING btree ("account_id","next_date");--> statement-breakpoint
CREATE INDEX "scheduled_transactions_transfer_account_id_index" ON "scheduled_transactions" USING btree ("transfer_account_id");