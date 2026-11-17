ALTER TABLE "category_targets" DROP CONSTRAINT "category_targets_fields_match_type";--> statement-breakpoint
ALTER TABLE "category_targets" ADD CONSTRAINT "category_targets_fields_match_type" CHECK ((
        ("category_targets"."type" = 'balance' and "category_targets"."target_month" is null and "category_targets"."period_unit" is null and "category_targets"."period_count" is null and "category_targets"."due_date" is null)
        or ("category_targets"."type" = 'balance_by_date' and "category_targets"."target_month" is not null and "category_targets"."period_unit" is null and "category_targets"."period_count" is null and "category_targets"."due_date" is null)
        or ("category_targets"."type" = 'set_aside' and "category_targets"."target_month" is null and "category_targets"."period_unit" is not null and "category_targets"."period_count" >= 1 and "category_targets"."due_date" is not null)
        or ("category_targets"."type" = 'refill' and "category_targets"."target_month" is null and "category_targets"."period_unit" in ('weeks', 'months', 'years') and "category_targets"."period_count" >= 1 and "category_targets"."due_date" is not null)
      ));