CREATE TYPE "public"."investment_booking_frequency" AS ENUM('monthly', 'quarterly', 'yearly');--> statement-breakpoint
CREATE TYPE "public"."investment_savings_mode" AS ENUM('schedules', 'fixed');--> statement-breakpoint
CREATE TYPE "public"."investment_target_kind" AS ENUM('default', 'amount', 'date');--> statement-breakpoint
CREATE TABLE "investment_return_bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"booking_date" date NOT NULL,
	"transaction_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "investment_terms" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"expected_return" bigint,
	"booking_frequency" "investment_booking_frequency" DEFAULT 'monthly' NOT NULL,
	"booking_day" integer DEFAULT 1 NOT NULL,
	"auto_booking" boolean NOT NULL,
	"savings_mode" "investment_savings_mode" NOT NULL,
	"savings_amount" bigint,
	"savings_day" integer DEFAULT 1 NOT NULL,
	"target_kind" "investment_target_kind" DEFAULT 'default' NOT NULL,
	"target_amount" bigint,
	"target_date" date,
	"accrual_start" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "investment_terms_return_range" CHECK ("investment_terms"."expected_return" is null or "investment_terms"."expected_return" between 0 and 100000000),
	CONSTRAINT "investment_terms_booking_day" CHECK ("investment_terms"."booking_day" between 1 and 31),
	CONSTRAINT "investment_terms_savings_day" CHECK ("investment_terms"."savings_day" between 1 and 31),
	CONSTRAINT "investment_terms_savings_amount" CHECK (("investment_terms"."savings_mode" = 'schedules' and "investment_terms"."savings_amount" is null) or ("investment_terms"."savings_mode" = 'fixed' and "investment_terms"."savings_amount" >= 0)),
	CONSTRAINT "investment_terms_target" CHECK (("investment_terms"."target_kind" = 'default' and "investment_terms"."target_amount" is null and "investment_terms"."target_date" is null) or ("investment_terms"."target_kind" = 'amount' and "investment_terms"."target_amount" > 0 and "investment_terms"."target_date" is null) or ("investment_terms"."target_kind" = 'date' and "investment_terms"."target_amount" is null and "investment_terms"."target_date" is not null))
);
--> statement-breakpoint
ALTER TABLE "investment_return_bookings" ADD CONSTRAINT "investment_return_bookings_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_return_bookings" ADD CONSTRAINT "investment_return_bookings_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_terms" ADD CONSTRAINT "investment_terms_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "investment_return_bookings_account_id_booking_date_index" ON "investment_return_bookings" USING btree ("account_id","booking_date");--> statement-breakpoint
CREATE INDEX "investment_return_bookings_transaction_id_index" ON "investment_return_bookings" USING btree ("transaction_id");