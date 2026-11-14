-- No transfers existed before this migration; null out dangling links anyway so the constraint
-- can never fail on existing data.
UPDATE "transactions" SET "transfer_transaction_id" = NULL WHERE "transfer_transaction_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "transactions" "other" WHERE "other"."id" = "transactions"."transfer_transaction_id");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_transfer_transaction_id_transactions_id_fk" FOREIGN KEY ("transfer_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transactions_transfer_transaction_id_index" ON "transactions" USING btree ("transfer_transaction_id");