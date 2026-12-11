import { db, isDbConfigured, type Queryable } from './db.ts';

const ALERT_TABLE_DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS "azure_subscription_budgets" (
    "id" INTEGER GENERATED ALWAYS AS IDENTITY NOT NULL,
    "subscription_id" VARCHAR(100) NOT NULL,
    "subscription_name" VARCHAR(255) NULL,
    "budget_name" VARCHAR(255) NULL,
    "budget_resource_id" VARCHAR(450) NOT NULL,
    "scope_type" VARCHAR(32) NOT NULL DEFAULT 'SUBSCRIPTION',
    "resource_group" VARCHAR(255) NULL,
    "category" VARCHAR(32) NOT NULL DEFAULT 'Cost',
    "filter_json" VARCHAR(2048) NULL,
    "amount" DECIMAL(18,2) NULL,
    "azure_current_spend" DECIMAL(18,2) NULL,
    "azure_forecast_spend" DECIMAL(18,2) NULL,
    "currency" VARCHAR(16) NOT NULL DEFAULT 'INR',
    "time_grain" VARCHAR(32) NOT NULL DEFAULT 'Monthly',
    "start_date" TIMESTAMP(3) NULL,
    "end_date" TIMESTAMP(3) NULL,
    "thresholds" VARCHAR(512) NULL,
    "contact_emails" VARCHAR(1024) NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'BUDGETED',
    "error_message" VARCHAR(1024) NULL,
    "last_notified_threshold" VARCHAR(32) NULL,
    "last_notified_month" CHAR(7) NULL,
    "last_notified_at" TIMESTAMP(3) NULL,
    "last_synced_at" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
    CONSTRAINT "PK_azure_subscription_budgets" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "azure_sub_budget_res_id_unique" ON "azure_subscription_budgets"("budget_resource_id")`,
  `CREATE INDEX IF NOT EXISTS "azure_sub_budget_sub_idx" ON "azure_subscription_budgets"("subscription_id")`,

  `CREATE TABLE IF NOT EXISTS "cloud_account_budgets" (
    "id" INTEGER GENERATED ALWAYS AS IDENTITY NOT NULL,
    "cloud_provider" VARCHAR(16) NOT NULL,
    "account_id" VARCHAR(128) NOT NULL,
    "account_name" VARCHAR(255) NOT NULL,
    "parent_account_id" VARCHAR(128) NULL,
    "monthly_budget" DECIMAL(18,2) NOT NULL,
    "billing_currency" VARCHAR(8) NOT NULL DEFAULT 'USD',
    "alert_email" VARCHAR(512) NOT NULL,
    "contact_name" VARCHAR(255) NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
    "last_notified_threshold" VARCHAR(32) NULL,
    "last_notified_month" CHAR(7) NULL,
    "last_notified_at" TIMESTAMP(3) NULL,
    "last_manual_email_at" TIMESTAMP(3) NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
    CONSTRAINT "PK_cloud_account_budgets" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "cloud_account_budgets_unique" ON "cloud_account_budgets"("cloud_provider", "account_id")`,
  `CREATE INDEX IF NOT EXISTS "cloud_account_budgets_provider_idx" ON "cloud_account_budgets"("cloud_provider")`,

  `CREATE TABLE IF NOT EXISTS "azure_daily_burst_alerts" (
    "id" INTEGER GENERATED ALWAYS AS IDENTITY NOT NULL,
    "evaluation_date" CHAR(10) NOT NULL,
    "previous_month" CHAR(7) NOT NULL,
    "subscription_id" VARCHAR(100) NOT NULL,
    "subscription_name" VARCHAR(255) NOT NULL,
    "previous_month_cost" DECIMAL(18,2) NOT NULL,
    "current_day_cost" DECIMAL(18,2) NOT NULL,
    "percent_of_prev_month" DECIMAL(10,2) NOT NULL,
    "billing_currency" VARCHAR(8) NOT NULL DEFAULT 'INR',
    "threshold_percent" DECIMAL(6,2) NOT NULL,
    "min_cost_floor" DECIMAL(18,2) NOT NULL,
    "top_drivers_json" TEXT NULL,
    "recipients" VARCHAR(1024) NOT NULL,
    "used_fallback_email" BOOLEAN NOT NULL DEFAULT FALSE,
    "transport" VARCHAR(32) NOT NULL,
    "sent" BOOLEAN NOT NULL DEFAULT FALSE,
    "error_message" VARCHAR(1024) NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
    CONSTRAINT "PK_azure_daily_burst_alerts" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "azure_daily_burst_unique" ON "azure_daily_burst_alerts"("evaluation_date", "subscription_id")`,
  `CREATE INDEX IF NOT EXISTS "azure_daily_burst_date_idx" ON "azure_daily_burst_alerts"("evaluation_date")`,

  `CREATE TABLE IF NOT EXISTS "alert_review_queue" (
    "id" INTEGER GENERATED ALWAYS AS IDENTITY NOT NULL,
    "run_date" CHAR(10) NOT NULL,
    "alert_kind" VARCHAR(32) NOT NULL,
    "dedup_key" VARCHAR(255) NOT NULL,
    "cloud_provider" VARCHAR(16) NOT NULL,
    "account_id" VARCHAR(128) NOT NULL,
    "account_name" VARCHAR(255) NOT NULL,
    "budget_name" VARCHAR(255) NULL,
    "scope_label" VARCHAR(255) NULL,
    "evaluation_period" VARCHAR(32) NOT NULL,
    "metric_summary" VARCHAR(512) NOT NULL,
    "subject" VARCHAR(512) NOT NULL,
    "intended_to" VARCHAR(1024) NOT NULL,
    "intended_cc" VARCHAR(1024) NULL,
    "recipient_sources" VARCHAR(255) NULL,
    "used_fallback" BOOLEAN NOT NULL DEFAULT FALSE,
    "html_content" TEXT NOT NULL,
    "text_content" TEXT NULL,
    "digest_sent" BOOLEAN NOT NULL DEFAULT FALSE,
    "digest_sent_at" TIMESTAMP(3) NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
    CONSTRAINT "PK_alert_review_queue" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "alert_review_queue_unique" ON "alert_review_queue"("run_date", "alert_kind", "dedup_key")`,
  `CREATE INDEX IF NOT EXISTS "alert_review_queue_run_date_idx" ON "alert_review_queue"("run_date", "digest_sent")`,

  // Upgrade paths for older tables that may lack newer columns.
  `ALTER TABLE "azure_daily_burst_alerts" ADD COLUMN IF NOT EXISTS "previous_month" CHAR(7) NULL`,
  `ALTER TABLE "azure_daily_burst_alerts" ADD COLUMN IF NOT EXISTS "previous_month_cost" DECIMAL(18,2) NULL`,
  `ALTER TABLE "azure_daily_burst_alerts" ADD COLUMN IF NOT EXISTS "percent_of_prev_month" DECIMAL(10,2) NULL`,
  `ALTER TABLE "azure_daily_burst_alerts" ADD COLUMN IF NOT EXISTS "min_cost_floor" DECIMAL(18,2) NULL`,

  `ALTER TABLE "azure_subscription_budgets" ADD COLUMN IF NOT EXISTS "budget_resource_id" VARCHAR(450) NULL`,
  `ALTER TABLE "azure_subscription_budgets" ADD COLUMN IF NOT EXISTS "scope_type" VARCHAR(32) NOT NULL DEFAULT 'SUBSCRIPTION'`,
  `ALTER TABLE "azure_subscription_budgets" ADD COLUMN IF NOT EXISTS "resource_group" VARCHAR(255) NULL`,
  `ALTER TABLE "azure_subscription_budgets" ADD COLUMN IF NOT EXISTS "category" VARCHAR(32) NOT NULL DEFAULT 'Cost'`,
  `ALTER TABLE "azure_subscription_budgets" ADD COLUMN IF NOT EXISTS "filter_json" VARCHAR(2048) NULL`,
  `ALTER TABLE "azure_subscription_budgets" ADD COLUMN IF NOT EXISTS "azure_current_spend" DECIMAL(18,2) NULL`,
  `ALTER TABLE "azure_subscription_budgets" ADD COLUMN IF NOT EXISTS "azure_forecast_spend" DECIMAL(18,2) NULL`,
  `ALTER TABLE "azure_subscription_budgets" ADD COLUMN IF NOT EXISTS "currency" VARCHAR(16) NOT NULL DEFAULT 'INR'`,
  `ALTER TABLE "azure_subscription_budgets" ADD COLUMN IF NOT EXISTS "last_notified_threshold" VARCHAR(32) NULL`,
  `ALTER TABLE "azure_subscription_budgets" ADD COLUMN IF NOT EXISTS "last_notified_month" CHAR(7) NULL`,
  `ALTER TABLE "azure_subscription_budgets" ADD COLUMN IF NOT EXISTS "last_notified_at" TIMESTAMP(3) NULL`,

  `UPDATE "azure_subscription_budgets"
   SET "budget_resource_id" = LOWER(LEFT("subscription_id" || '/' || COALESCE("budget_name", CAST("id" AS VARCHAR(20))), 450))
   WHERE "budget_resource_id" IS NULL`,
  `ALTER TABLE "azure_subscription_budgets" ALTER COLUMN "budget_resource_id" SET NOT NULL`,
  `ALTER TABLE "azure_subscription_budgets" DROP CONSTRAINT IF EXISTS "azure_sub_budget_unique"`,
  `DROP INDEX IF EXISTS "azure_sub_budget_unique"`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "azure_sub_budget_res_id_unique" ON "azure_subscription_budgets"("budget_resource_id")`,
];

export async function ensureAlertTablesExist(client: Queryable = db): Promise<void> {
  if (!isDbConfigured() || !client || typeof client.execute !== 'function') {
    return;
  }

  try {
    for (const stmt of ALERT_TABLE_DDL) {
      await client.execute(stmt);
    }
  } catch (err: any) {
    console.warn('[DB] Table creation check warning:', err.message);
  }
}
