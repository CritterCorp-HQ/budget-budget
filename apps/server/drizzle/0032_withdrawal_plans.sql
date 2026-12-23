CREATE TYPE "public"."withdrawal_mode" AS ENUM('amount', 'duration');--> statement-breakpoint
CREATE TYPE "public"."withdrawal_tax_kind" AS ENUM('equity', 'mixed', 'fund', 'interest');--> statement-breakpoint
CREATE TABLE "withdrawal_plans" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"mode" "withdrawal_mode" NOT NULL,
	"amount" bigint,
	"years" integer,
	"start_date" date,
	"return_rate" bigint,
	"indexed" boolean NOT NULL,
	"tax_kind" "withdrawal_tax_kind" NOT NULL,
	"church_tax" integer NOT NULL,
	"allowance" bigint NOT NULL,
	"base_rate" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "withdrawal_plans_church_tax" CHECK ("withdrawal_plans"."church_tax" in (0, 8, 9)),
	CONSTRAINT "withdrawal_plans_values" CHECK ("withdrawal_plans"."allowance" >= 0 and "withdrawal_plans"."base_rate" between 0 and 100000000 and ("withdrawal_plans"."return_rate" is null or "withdrawal_plans"."return_rate" between 0 and 100000000)),
	CONSTRAINT "withdrawal_plans_mode" CHECK (("withdrawal_plans"."mode" = 'amount' and "withdrawal_plans"."amount" > 0 and "withdrawal_plans"."years" is null) or ("withdrawal_plans"."mode" = 'duration' and "withdrawal_plans"."years" between 1 and 60 and "withdrawal_plans"."amount" is null))
);
--> statement-breakpoint
ALTER TABLE "withdrawal_plans" ADD CONSTRAINT "withdrawal_plans_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;