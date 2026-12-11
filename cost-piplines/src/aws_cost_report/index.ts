/**
 * src/aws_cost_report/index.ts
 *
 * AWS Report Seeder for PostgreSQL.
 * Ingests generated CSV & JSON reports from AWSReports/ into PostgreSQL aws_* tables.
 * Follows the same DB-first + fallback pattern as Azure.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { queryOne, execute, insertMany, isDbConfigured } from '../server/db.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load .env
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../cost-dashboard/.env') });

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const BASE_REPORTS_DIR = path.join(PROJECT_ROOT, 'AWSReports');

// Basic CSV parser to avoid external import quirks
function readCsvRecords(filePath: string): Record<string, string>[] {
  if (!fs.existsSync(filePath)) return [];
  const content = fs.readFileSync(filePath, 'utf-8');
  const lines = content.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];

  const headers = parseCsvLine(lines[0]);
  const records: Record<string, string>[] = [];

  for (let i = 1; i < lines.length; i++) {
    const values = parseCsvLine(lines[i]);
    if (values.length === headers.length) {
      const row: Record<string, string> = {};
      headers.forEach((h, idx) => {
        row[h] = values[idx];
      });
      records.push(row);
    }
  }
  return records;
}

function parseCsvLine(text: string): string[] {
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (inQuotes && text[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += char;
    }
  }
  result.push(cur.trim());
  return result;
}

function num(val: any, fallback = 0): number {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  return isNaN(n) ? fallback : n;
}

export async function seedAwsReports(): Promise<{ success: boolean; message: string }> {
  if (!isDbConfigured()) {
    console.warn('⚠️ [AWS Seeder] Database not configured (check DATABASE_URL). Skipping DB seed.');
    return { success: false, message: 'DATABASE_NOT_CONFIGURED' };
  }

  console.log('🌱 [AWS Seeder] Starting AWS PostgreSQL seeding from AWSReports/...');

  // Discover accounts
  const accountsJsonPath = path.join(BASE_REPORTS_DIR, 'accounts', 'accounts.json');
  let accountsList: Array<{ id: string; name: string; path?: string }> = [];

  if (fs.existsSync(accountsJsonPath)) {
    try {
      accountsList = JSON.parse(fs.readFileSync(accountsJsonPath, 'utf-8'));
    } catch {
      // ignore
    }
  }

  if (!accountsList.length) {
    accountsList = [
      { id: 'account-1', name: process.env.AWS_ACCOUNT_NAME || 'AWS Primary Account' },
    ];
  }

  let seededCount = 0;

  for (let i = 0; i < accountsList.length; i++) {
    const accConfig = accountsList[i];
    const configId = accConfig.id || `account-${i + 1}`;
    const accountName = accConfig.name || configId;
    const isPrimary = i === 0;

    // Determine account report directory
    let reportDir = path.join(BASE_REPORTS_DIR, 'accounts', configId, 'latest');
    if (!fs.existsSync(reportDir)) {
      reportDir = path.join(BASE_REPORTS_DIR, 'latest');
    }

    if (!fs.existsSync(reportDir)) {
      console.warn(`  ⚠️ Report folder not found for ${configId}: ${reportDir}`);
      continue;
    }

    console.log(`  📦 Processing account ${configId} (${accountName})...`);

    // 1. Extract 12-digit account ID if present in name
    let extractedAwsId: string | null = null;
    const match = accountName.match(/\b\d{4}-?\d{4}-?\d{4}\b/);
    if (match) {
      extractedAwsId = match[0].replace(/-/g, '');
    }

    // 2. Upsert AwsAccount
    const accountRecord = await queryOne<{ id: number }>(
      `INSERT INTO "aws_accounts" ("config_id", "name", "aws_account_id", "is_primary", "is_active")
       VALUES ($1, $2, $3, $4, true)
       ON CONFLICT ("config_id") DO UPDATE SET
         "name" = EXCLUDED."name",
         "aws_account_id" = EXCLUDED."aws_account_id",
         "is_primary" = EXCLUDED."is_primary",
         "is_active" = true,
         "updated_at" = CURRENT_TIMESTAMP
       RETURNING "id"`,
      [configId, accountName, extractedAwsId, isPrimary]
    );
    if (!accountRecord) {
      throw new Error(`Failed to upsert aws_accounts for configId=${configId}`);
    }

    // 3. Create AwsReportRun
    const runStamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const reportRun = await queryOne<{ id: number }>(
      `INSERT INTO "aws_report_runs" ("account_id", "run_stamp", "status")
       VALUES ($1, $2, 'started')
       RETURNING "id"`,
      [accountRecord.id, runStamp]
    );
    if (!reportRun) {
      throw new Error(`Failed to create aws_report_runs for accountId=${accountRecord.id}`);
    }

    const reportRunId = reportRun.id;

    // 4. Ingest monthly_totals_last_6_months.csv
    const monthlyTotalsRows = readCsvRecords(path.join(reportDir, 'monthly_totals_last_6_months.csv'));
    let currentMonth = '';
    if (monthlyTotalsRows.length > 0) {
      currentMonth = monthlyTotalsRows[monthlyTotalsRows.length - 1].Month || '';
      await insertMany(
        { query: async () => [], queryOne: async () => null, execute },
        'aws_monthly_totals',
        ['report_run_id', 'month', 'total_cost', 'is_current_month'],
        monthlyTotalsRows.map((r, idx) => [
          reportRunId,
          r.Month,
          num(r['Total Cost']),
          idx === monthlyTotalsRows.length - 1,
        ])
      );
    }

    // 5. Ingest mom_change.csv
    const momRows = readCsvRecords(path.join(reportDir, 'mom_change.csv'));
    if (momRows.length > 0) {
      await insertMany(
        { query: async () => [], queryOne: async () => null, execute },
        'aws_mom_change',
        ['report_run_id', 'month', 'total_cost', 'previous_month_cost', 'difference', 'mom_percent_change'],
        momRows.map((r) => [
          reportRunId,
          r.Month,
          num(r['Total Cost']),
          r['Previous Month Cost'] ? num(r['Previous Month Cost']) : null,
          r.Difference ? num(r.Difference) : null,
          r['MoM % Change'] ? num(r['MoM % Change']) : null,
        ])
      );
    }

    // 6. Ingest top_10_services.csv
    const topServicesRows = readCsvRecords(path.join(reportDir, 'top_10_services.csv'));
    if (topServicesRows.length > 0) {
      await insertMany(
        { query: async () => [], queryOne: async () => null, execute },
        'aws_top_services',
        ['report_run_id', 'month', 'rank', 'service', 'cost'],
        topServicesRows.map((r, idx) => [
          reportRunId,
          currentMonth || 'latest',
          idx + 1,
          r.Service,
          num(r.Cost || r['Total Cost']),
        ])
      );
    }

    // 7. Ingest cost_by_service_wide.csv (unpivot)
    const serviceWideRows = readCsvRecords(path.join(reportDir, 'cost_by_service_wide.csv'));
    if (serviceWideRows.length > 0) {
      const unpivoted: any[][] = [];
      const sample = serviceWideRows[0];
      const hasMonthCol = 'Month' in sample;
      const hasServiceCol = 'Service' in sample;

      if (hasMonthCol) {
        // Format where each row is a month, and columns are service names
        const serviceCols = Object.keys(sample).filter((k) => k !== 'Month' && k !== 'Total Cost');
        serviceWideRows.forEach((row) => {
          const m = row.Month;
          if (!m) return;
          serviceCols.forEach((srv) => {
            const costVal = num(row[srv]);
            if (costVal > 0) {
              unpivoted.push([reportRunId, m, srv, costVal]);
            }
          });
        });
      } else if (hasServiceCol) {
        // Format where each row is a service, and columns are months
        const monthCols = Object.keys(sample).filter((k) => /^\d{4}-\d{2}$/.test(k));
        serviceWideRows.forEach((row) => {
          const srv = row.Service;
          if (!srv) return;
          monthCols.forEach((m) => {
            const costVal = num(row[m]);
            if (costVal > 0) {
              unpivoted.push([reportRunId, m, srv, costVal]);
            }
          });
        });
      }

      if (unpivoted.length > 0) {
        await insertMany(
          { query: async () => [], queryOne: async () => null, execute },
          'aws_cost_by_service',
          ['report_run_id', 'month', 'service', 'cost'],
          unpivoted
        );
      }
    }

    // 8. Ingest cost_by_linked_account_wide.csv (unpivot)
    const linkedWideRows = readCsvRecords(path.join(reportDir, 'cost_by_linked_account_wide.csv'));
    if (linkedWideRows.length > 0) {
      const unpivotedLinked: any[][] = [];
      const sample = linkedWideRows[0];
      const monthCols = Object.keys(sample).filter((k) => /^\d{4}-\d{2}$/.test(k));

      linkedWideRows.forEach((row) => {
        const acc = row['Linked Account'];
        if (!acc) return;
        monthCols.forEach((m) => {
          unpivotedLinked.push([reportRunId, acc, m, num(row[m])]);
        });
      });

      if (unpivotedLinked.length > 0) {
        await insertMany(
          { query: async () => [], queryOne: async () => null, execute },
          'aws_cost_by_linked_account',
          ['report_run_id', 'linked_account', 'month', 'cost'],
          unpivotedLinked
        );
      }
    }

    // 9. Ingest account_cost_variance.csv
    const varianceRows = readCsvRecords(path.join(reportDir, 'account_cost_variance.csv'));
    if (varianceRows.length > 0) {
      await insertMany(
        { query: async () => [], queryOne: async () => null, execute },
        'aws_account_cost_variance',
        ['report_run_id', 'linked_account', 'prev_month_cost', 'curr_month_cost', 'difference', 'percentage_change'],
        varianceRows.map((r) => [
          reportRunId,
          r['Linked Account'],
          num(r['Prev Month Cost'] ?? r['Previous Month Cost']),
          num(r['Curr Month Cost'] ?? r['Current Month Cost'] ?? r['Mean Monthly Cost']),
          num(r.Difference),
          num(r['Percentage Change'] ?? r['Latest vs Mean %']),
        ])
      );
    }

    // 10. Ingest pareto_analysis.csv / cost_concentration_pareto.csv
    let paretoRows = readCsvRecords(path.join(reportDir, 'pareto_analysis.csv'));
    if (!paretoRows.length) {
      paretoRows = readCsvRecords(path.join(reportDir, 'cost_concentration_pareto.csv'));
    }
    if (paretoRows.length > 0) {
      await insertMany(
        { query: async () => [], queryOne: async () => null, execute },
        'aws_pareto_analysis',
        ['report_run_id', 'month', 'rank', 'service', 'cost', 'cumulative_cost', 'cumulative_percent', 'pareto_class'],
        paretoRows.map((r, idx) => [
          reportRunId,
          r.Month || currentMonth || 'latest',
          idx + 1,
          r.Service,
          num(r.Cost ?? r['Total Spend']),
          num(r['Cumulative Cost'] ?? r['Cumulative Spend']),
          num(r['Cumulative %']),
          r['Pareto Class'] || r.Category || 'Other',
        ])
      );
    }

    // 11. Ingest anomaly_flags.csv
    const anomalyRows = readCsvRecords(path.join(reportDir, 'anomaly_flags.csv'));
    if (anomalyRows.length > 0) {
      await insertMany(
        { query: async () => [], queryOne: async () => null, execute },
        'aws_anomaly_flags',
        ['report_run_id', 'month', 'total_cost', 'rolling_avg', 'rolling_std', 'anomaly_flag', 'is_anomaly'],
        anomalyRows.map((r) => [
          reportRunId,
          r.Month,
          num(r['Total Cost'] ?? r.Cost),
          r['Rolling Avg'] || r['Rolling Mean'] ? num(r['Rolling Avg'] ?? r['Rolling Mean']) : null,
          r['Rolling Std'] ? num(r['Rolling Std']) : null,
          r['Anomaly Flag'] || r.Severity || 'Normal',
          r['Is Anomaly'] === 'true' || r['Is Anomaly'] === '1' || r.Severity === 'High',
        ])
      );
    }

    // 12. Ingest recurring_vs_onetime.csv
    const recurringRows = readCsvRecords(path.join(reportDir, 'recurring_vs_onetime.csv'));
    if (recurringRows.length > 0) {
      await insertMany(
        { query: async () => [], queryOne: async () => null, execute },
        'aws_recurring_vs_onetime',
        ['report_run_id', 'service', 'active_months', 'total_months_in_run', 'active_percent', 'total_cost_over_period', 'classification'],
        recurringRows.map((r) => [
          reportRunId,
          r.Service,
          parseInt(r['Active Months'] || '1', 10),
          parseInt(r['Months in Scope'] || r['Total Months'] || '6', 10),
          num(r['Presence %'] ?? r['Active %']),
          num(r['Total Cost']),
          r.Classification || 'Variable',
        ])
      );
    }

    // 13. Ingest new_services_flag.csv
    const newServiceRows = readCsvRecords(path.join(reportDir, 'new_services_flag.csv'));
    if (newServiceRows.length > 0) {
      await insertMany(
        { query: async () => [], queryOne: async () => null, execute },
        'aws_new_services_flag',
        ['report_run_id', 'service', 'cost_in_latest_month', 'first_seen_month', 'note'],
        newServiceRows.map((r) => [
          reportRunId,
          r.Service,
          num(r.Cost ?? r['Cost in Latest Month']),
          r.Month || r['First Seen Month'] || currentMonth || 'latest',
          r['Flag Type'] || r.Note || 'New Service',
        ])
      );
    }

    // 14. Ingest category_monthly_costs.csv
    const categoryRows = readCsvRecords(path.join(reportDir, 'category_monthly_costs.csv'));
    if (categoryRows.length > 0) {
      await insertMany(
        { query: async () => [], queryOne: async () => null, execute },
        'aws_category_monthly_costs',
        ['report_run_id', 'month', 'category', 'cost', 'share_percent'],
        categoryRows.map((r) => [
          reportRunId,
          r.Month,
          r.Category,
          num(r.Cost),
          num(r['Share %'] ?? r['Share Percent']),
        ])
      );
    }

    // 15. Ingest forecast_simple.csv / forecast_next_month.csv
    let forecastRows = readCsvRecords(path.join(reportDir, 'forecast_simple.csv'));
    if (!forecastRows.length) {
      forecastRows = readCsvRecords(path.join(reportDir, 'forecast_next_month.csv'));
    }
    if (forecastRows.length > 0) {
      await insertMany(
        { query: async () => [], queryOne: async () => null, execute },
        'aws_forecast',
        ['report_run_id', 'forecast_month', 'projected_cost', 'method'],
        forecastRows.map((r) => [
          reportRunId,
          r.Month || r['Forecast Month'],
          num(r['Forecasted Cost'] ?? r['Projected Cost'] ?? r['Actual Cost']),
          r.Method || 'Moving Average',
        ])
      );
    }

    // 16. Ingest service_volatility.csv / cost_volatility.csv
    let volatilityRows = readCsvRecords(path.join(reportDir, 'service_volatility.csv'));
    if (!volatilityRows.length) {
      volatilityRows = readCsvRecords(path.join(reportDir, 'cost_volatility.csv'));
    }
    if (volatilityRows.length > 0) {
      await insertMany(
        { query: async () => [], queryOne: async () => null, execute },
        'aws_service_volatility',
        ['report_run_id', 'service', 'mean', 'std_dev', 'coefficient_of_variation_percent'],
        volatilityRows.map((r) => [
          reportRunId,
          r.Service,
          num(r.Mean || r['Mean Monthly Cost']),
          num(r['Std Dev']),
          num(r['Coeff of Variation']),
        ])
      );
    }

    // 17. Ingest budgets_overview.csv
    const budgetRows = readCsvRecords(path.join(reportDir, 'budgets_overview.csv'));
    if (budgetRows.length > 0) {
      await insertMany(
        { query: async () => [], queryOne: async () => null, execute },
        'aws_budgets_overview',
        [
          'report_run_id',
          'budget_name',
          'limit_amount',
          'current_used',
          'forecasted_spend',
          'current_vs_budget_percent',
          'threshold_status',
          'health_status',
        ],
        budgetRows.map((r) => {
          const limit = num(r['Budget Limit'] ?? r.Limit);
          const used = num(r['Current Spend'] ?? r['Current Used']);
          const forecast = num(r['Forecasted Spend']);
          const pct = limit > 0 ? Number(((used / limit) * 100).toFixed(2)) : 0;
          const thresholdStatus = r['Threshold Status'] || (pct >= 100 ? 'Exceeded (1)' : pct >= 80 ? 'Warning' : 'OK');
          const healthStatus = r['Health Status'] || (pct >= 100 ? 'Alert' : 'Healthy');
          return [
            reportRunId,
            r['Budget Name'],
            limit,
            used,
            forecast,
            pct,
            thresholdStatus,
            healthStatus,
          ];
        })
      );
    }

    // 18. Ingest unbudgeted_accounts.csv
    const unbudgetedRows = readCsvRecords(path.join(reportDir, 'unbudgeted_accounts.csv'));
    if (unbudgetedRows.length > 0) {
      await insertMany(
        { query: async () => [], queryOne: async () => null, execute },
        'aws_unbudgeted_accounts',
        [
          'report_run_id',
          'account_name',
          'aws_account_id',
          'status',
          'current_month_spend',
          'previous_month_spend',
          'mom_change_percent',
          'top_cost_driver',
        ],
        unbudgetedRows.map((r) => [
          reportRunId,
          r['Account Name'] || 'Unknown',
          (r['Account ID'] || '000000000000').slice(0, 12),
          r.Status || 'ACTIVE',
          num(r['Monthly Spend'] ?? r['Current Month Spend']),
          num(r['Previous Month Spend']),
          num(r['MoM Change %']),
          r['Top Cost Driver'] || null,
        ])
      );
    }

    // 19. Ingest governance_summary.json
    const govSummaryPath = path.join(reportDir, 'governance_summary.json');
    if (fs.existsSync(govSummaryPath)) {
      try {
        const gov = JSON.parse(fs.readFileSync(govSummaryPath, 'utf-8'));
        await execute(
          `INSERT INTO "aws_governance_summary" (
            "report_run_id", "total_accounts", "active_accounts", "suspended_accounts",
            "accounts_with_budget", "accounts_with_no_budget", "budget_coverage_pct",
            "selected_month", "active_spend_total", "spend_under_budget", "spend_with_no_budget",
            "share_spend_uncovered_pct", "sum_budget_limits", "suspended_accounts_charging_count",
            "suspended_accounts_spend_total", "suspended_period_label"
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
          [
            reportRunId,
            gov.totalAccounts || 0,
            gov.activeAccounts || 0,
            gov.suspendedAccounts || 0,
            gov.accountsWithBudget || 0,
            gov.accountsWithNoBudget || 0,
            num(gov.budgetCoveragePct),
            gov.selectedMonth || currentMonth,
            num(gov.activeSpendTotal),
            num(gov.spendUnderBudget),
            num(gov.spendWithNoBudget),
            num(gov.shareSpendUncoveredPct),
            num(gov.sumBudgetLimits),
            gov.suspendedAccountsChargingCount || 0,
            num(gov.suspendedAccountsSpendTotal),
            gov.suspendedPeriodLabel || 'Current Month',
          ]
        );
      } catch (err: any) {
        console.warn(`    ⚠️ Failed to parse governance_summary.json for ${configId}:`, err.message);
      }
    }

    // Mark run as success
    await execute(
      `UPDATE "aws_report_runs"
       SET "status" = 'success',
           "completed_at" = CURRENT_TIMESTAMP,
           "current_month" = $1
       WHERE "id" = $2`,
      [currentMonth, reportRunId]
    );

    console.log(`  ✅ Successfully seeded AWS reports for ${configId} into PostgreSQL (Run #${reportRunId}).`);
    seededCount++;
  }

  console.log(`🎉 [AWS Seeder] Finished seeding ${seededCount} AWS account(s) into PostgreSQL.`);
  return { success: true, message: `Seeded ${seededCount} accounts` };
}

// Auto-run if executed directly as a script
if (process.argv[1] && process.argv[1].endsWith('aws_cost_report/index.ts')) {
  seedAwsReports()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Fatal error in AWS Seeder:', err);
      process.exit(1);
    });
}
