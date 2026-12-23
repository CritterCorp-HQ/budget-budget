ALTER TABLE "budget_settings" ADD COLUMN "expected_inflation" bigint DEFAULT 2000000 NOT NULL;--> statement-breakpoint
ALTER TABLE "investment_terms" ADD COLUMN "target_price_basis" date;--> statement-breakpoint
ALTER TABLE "budget_settings" ADD CONSTRAINT "budget_settings_inflation_range" CHECK ("budget_settings"."expected_inflation" between 0 and 100000000);--> statement-breakpoint
ALTER TABLE "investment_terms" ADD CONSTRAINT "investment_terms_price_basis" CHECK ("investment_terms"."target_price_basis" is null or "investment_terms"."target_kind" = 'amount');