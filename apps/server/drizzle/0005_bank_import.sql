CREATE TYPE "public"."import_run_trigger" AS ENUM('scheduled', 'manual', 'reauthorization');--> statement-breakpoint
CREATE TYPE "public"."rule_field" AS ENUM('payee', 'memo');--> statement-breakpoint
CREATE TYPE "public"."rule_operator" AS ENUM('contains', 'equals', 'starts_with');--> statement-breakpoint
CREATE TYPE "public"."sync_schedule" AS ENUM('off', 'daily', 'twice_daily', 'four_times_daily');--> statement-breakpoint
CREATE TABLE "ignored_imports" (
	"account_id" uuid NOT NULL,
	"import_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ignored_imports_account_id_import_id_pk" PRIMARY KEY("account_id","import_id")
);
--> statement-breakpoint
CREATE TABLE "payee_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"budget_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"field" "rule_field" NOT NULL,
	"operator" "rule_operator" NOT NULL,
	"value" text NOT NULL,
	"amount" bigint,
	"set_payee_id" uuid,
	"set_category_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD COLUMN "bank_balance" bigint;--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD COLUMN "bank_balance_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD COLUMN "vanished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bank_connections" ADD COLUMN "sync_schedule" "sync_schedule" DEFAULT 'twice_daily' NOT NULL;--> statement-breakpoint
ALTER TABLE "import_runs" ADD COLUMN "trigger" "import_run_trigger" DEFAULT 'scheduled' NOT NULL;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "approved" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "ignored_imports" ADD CONSTRAINT "ignored_imports_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payee_rules" ADD CONSTRAINT "payee_rules_budget_id_budgets_id_fk" FOREIGN KEY ("budget_id") REFERENCES "public"."budgets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payee_rules" ADD CONSTRAINT "payee_rules_set_payee_id_payees_id_fk" FOREIGN KEY ("set_payee_id") REFERENCES "public"."payees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payee_rules" ADD CONSTRAINT "payee_rules_set_category_id_categories_id_fk" FOREIGN KEY ("set_category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payee_rules_budget_id_sort_order_index" ON "payee_rules" USING btree ("budget_id","sort_order");--> statement-breakpoint
ALTER TABLE "bank_provider_credentials" ADD CONSTRAINT "bank_provider_credentials_budgetId_unique" UNIQUE("budget_id");