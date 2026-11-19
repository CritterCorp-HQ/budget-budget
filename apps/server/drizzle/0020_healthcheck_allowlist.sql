CREATE TYPE "public"."healthcheck_allowlist_kind" AS ENUM('host', 'network');--> statement-breakpoint
CREATE TABLE "healthcheck_allowlist" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "healthcheck_allowlist_kind" NOT NULL,
	"value" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "healthcheck_allowlist_value_unique" UNIQUE("value")
);
