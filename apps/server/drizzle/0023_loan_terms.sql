CREATE TYPE "public"."loan_booking_frequency" AS ENUM('monthly', 'quarterly', 'yearly');--> statement-breakpoint
CREATE TYPE "public"."loan_payment_mode" AS ENUM('schedules', 'annuity', 'principal');--> statement-breakpoint
CREATE TYPE "public"."loan_rate_period" AS ENUM('year', 'month');--> statement-breakpoint
CREATE TABLE "loan_interest_bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"booking_date" date NOT NULL,
	"transaction_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "loan_terms" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"interest_rate" bigint NOT NULL,
	"rate_period" "loan_rate_period" DEFAULT 'year' NOT NULL,
	"booking_frequency" "loan_booking_frequency" DEFAULT 'monthly' NOT NULL,
	"booking_day" integer DEFAULT 1 NOT NULL,
	"auto_booking" boolean NOT NULL,
	"payment_mode" "loan_payment_mode" NOT NULL,
	"payment_amount" bigint,
	"payment_day" integer DEFAULT 1 NOT NULL,
	"accrual_start" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loan_terms_rate_range" CHECK ("loan_terms"."interest_rate" between 0 and 100000000),
	CONSTRAINT "loan_terms_booking_day" CHECK ("loan_terms"."booking_day" between 1 and 31),
	CONSTRAINT "loan_terms_payment_day" CHECK ("loan_terms"."payment_day" between 1 and 31),
	CONSTRAINT "loan_terms_payment_amount" CHECK (("loan_terms"."payment_mode" = 'schedules' and "loan_terms"."payment_amount" is null) or ("loan_terms"."payment_mode" <> 'schedules' and "loan_terms"."payment_amount" > 0))
);
--> statement-breakpoint
ALTER TABLE "loan_interest_bookings" ADD CONSTRAINT "loan_interest_bookings_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_interest_bookings" ADD CONSTRAINT "loan_interest_bookings_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_terms" ADD CONSTRAINT "loan_terms_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "loan_interest_bookings_account_id_booking_date_index" ON "loan_interest_bookings" USING btree ("account_id","booking_date");--> statement-breakpoint
CREATE INDEX "loan_interest_bookings_transaction_id_index" ON "loan_interest_bookings" USING btree ("transaction_id");