ALTER TABLE "transactions" ADD COLUMN "starting_balance" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Backfill: the opening balance was inserted in the same database transaction as its account,
-- so both rows carry the same now() as created_at.
UPDATE "transactions" SET "starting_balance" = true FROM "accounts" WHERE "accounts"."id" = "transactions"."account_id" AND "transactions"."created_at" = "accounts"."created_at";
