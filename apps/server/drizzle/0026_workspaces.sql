CREATE TABLE "budget_settings" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"currency" text NOT NULL,
	"method" "budgeting_method" DEFAULT 'zero_based_envelope' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "api_token_budgets" RENAME TO "api_token_workspaces";--> statement-breakpoint
ALTER TABLE "budget_members" RENAME TO "workspace_members";--> statement-breakpoint
ALTER TABLE "budgets" RENAME TO "workspaces";--> statement-breakpoint
ALTER TABLE "workspaces" RENAME CONSTRAINT "budgets_pkey" TO "workspaces_pkey";--> statement-breakpoint
ALTER TABLE "accounts" RENAME COLUMN "budget_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "api_token_workspaces" RENAME COLUMN "budget_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "bank_connections" RENAME COLUMN "budget_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "bank_provider_credentials" RENAME COLUMN "budget_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "workspace_members" RENAME COLUMN "budget_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "categories" RENAME COLUMN "budget_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "category_groups" RENAME COLUMN "budget_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "invitations" RENAME COLUMN "budget_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "payee_rules" RENAME COLUMN "budget_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "payees" RENAME COLUMN "budget_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "scheduled_transactions" RENAME COLUMN "budget_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "tags" RENAME COLUMN "budget_id" TO "workspace_id";--> statement-breakpoint
ALTER TABLE "bank_provider_credentials" DROP CONSTRAINT "bank_provider_credentials_budgetId_unique";--> statement-breakpoint
ALTER TABLE "accounts" DROP CONSTRAINT "accounts_budget_id_budgets_id_fk";
--> statement-breakpoint
ALTER TABLE "api_token_workspaces" DROP CONSTRAINT "api_token_budgets_token_id_api_tokens_id_fk";
--> statement-breakpoint
ALTER TABLE "api_token_workspaces" DROP CONSTRAINT "api_token_budgets_budget_id_budgets_id_fk";
--> statement-breakpoint
ALTER TABLE "bank_connections" DROP CONSTRAINT "bank_connections_budget_id_budgets_id_fk";
--> statement-breakpoint
ALTER TABLE "bank_provider_credentials" DROP CONSTRAINT "bank_provider_credentials_budget_id_budgets_id_fk";
--> statement-breakpoint
ALTER TABLE "workspace_members" DROP CONSTRAINT "budget_members_budget_id_budgets_id_fk";
--> statement-breakpoint
ALTER TABLE "workspace_members" DROP CONSTRAINT "budget_members_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "categories" DROP CONSTRAINT "categories_budget_id_budgets_id_fk";
--> statement-breakpoint
ALTER TABLE "category_groups" DROP CONSTRAINT "category_groups_budget_id_budgets_id_fk";
--> statement-breakpoint
ALTER TABLE "invitations" DROP CONSTRAINT "invitations_budget_id_budgets_id_fk";
--> statement-breakpoint
ALTER TABLE "payee_rules" DROP CONSTRAINT "payee_rules_budget_id_budgets_id_fk";
--> statement-breakpoint
ALTER TABLE "payees" DROP CONSTRAINT "payees_budget_id_budgets_id_fk";
--> statement-breakpoint
ALTER TABLE "scheduled_transactions" DROP CONSTRAINT "scheduled_transactions_budget_id_budgets_id_fk";
--> statement-breakpoint
ALTER TABLE "tags" DROP CONSTRAINT "tags_budget_id_budgets_id_fk";
--> statement-breakpoint
DROP INDEX "accounts_budget_id_index";--> statement-breakpoint
DROP INDEX "invitations_budget_id_index";--> statement-breakpoint
DROP INDEX "payee_rules_budget_id_sort_order_index";--> statement-breakpoint
DROP INDEX "scheduled_transactions_budget_id_index";--> statement-breakpoint
DROP INDEX "categories_one_income_per_budget";--> statement-breakpoint
DROP INDEX "payees_budget_name_unique";--> statement-breakpoint
DROP INDEX "tags_budget_name_unique";--> statement-breakpoint
ALTER TABLE "api_token_workspaces" DROP CONSTRAINT "api_token_budgets_token_id_budget_id_pk";--> statement-breakpoint
ALTER TABLE "workspace_members" DROP CONSTRAINT "budget_members_budget_id_user_id_pk";--> statement-breakpoint
ALTER TABLE "api_token_workspaces" ADD CONSTRAINT "api_token_workspaces_token_id_workspace_id_pk" PRIMARY KEY("token_id","workspace_id");--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id");--> statement-breakpoint
ALTER TABLE "budget_settings" ADD CONSTRAINT "budget_settings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_token_workspaces" ADD CONSTRAINT "api_token_workspaces_token_id_api_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."api_tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_token_workspaces" ADD CONSTRAINT "api_token_workspaces_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_connections" ADD CONSTRAINT "bank_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_provider_credentials" ADD CONSTRAINT "bank_provider_credentials_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_groups" ADD CONSTRAINT "category_groups_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payee_rules" ADD CONSTRAINT "payee_rules_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payees" ADD CONSTRAINT "payees_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_transactions" ADD CONSTRAINT "scheduled_transactions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_workspace_id_index" ON "accounts" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "invitations_workspace_id_index" ON "invitations" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "payee_rules_workspace_id_sort_order_index" ON "payee_rules" USING btree ("workspace_id","sort_order");--> statement-breakpoint
CREATE INDEX "scheduled_transactions_workspace_id_index" ON "scheduled_transactions" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_one_income_per_budget" ON "categories" USING btree ("workspace_id") WHERE "categories"."kind" = 'income';--> statement-breakpoint
CREATE UNIQUE INDEX "payees_budget_name_unique" ON "payees" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "tags_budget_name_unique" ON "tags" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
INSERT INTO "budget_settings" ("workspace_id", "currency", "method", "created_at", "updated_at") SELECT "id", "currency", "method", "created_at", "updated_at" FROM "workspaces";--> statement-breakpoint
ALTER TABLE "workspaces" DROP COLUMN "currency";--> statement-breakpoint
ALTER TABLE "workspaces" DROP COLUMN "method";--> statement-breakpoint
ALTER TABLE "bank_provider_credentials" ADD CONSTRAINT "bank_provider_credentials_workspaceId_unique" UNIQUE("workspace_id");