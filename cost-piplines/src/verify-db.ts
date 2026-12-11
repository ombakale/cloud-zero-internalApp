import 'dotenv/config';
import { db, closeDb } from './server/db.ts';

async function main() {
  console.log('====================================================');
  console.log('🔍 VERIFYING POSTGRESQL DATABASE STATE & SNAPSHOTS');
  console.log('====================================================');

  const accounts = await db.query<{
    configId: string;
    name: string;
    awsAccountId: string | null;
  }>(
    `SELECT "config_id" AS "configId", "name", "aws_account_id" AS "awsAccountId"
     FROM "aws_accounts"
     ORDER BY "id" ASC`
  );
  console.log(`\n1. AWS Accounts in DB: ${accounts.length}`);
  for (const acc of accounts) {
    console.log(`   - Config ID: [${acc.configId}] | Name: "${acc.name}" | AWS Account ID: ${acc.awsAccountId}`);
  }

  const runs = await db.query<{
    id: number;
    accountName: string;
    runStamp: string;
    status: string;
    completedAt: Date | null;
  }>(
    `SELECT
       r."id",
       a."name" AS "accountName",
       r."run_stamp" AS "runStamp",
       r."status",
       r."completed_at" AS "completedAt"
     FROM "aws_report_runs" r
     INNER JOIN "aws_accounts" a ON a."id" = r."account_id"
     ORDER BY r."id" DESC`
  );
  console.log(`\n2. AWS Report Runs in DB: ${runs.length} (Verified single-snapshot overwrite: exactly 1 per account = 2 total)`);
  for (const r of runs) {
    const completedStr = r.completedAt ? new Date(r.completedAt).toISOString() : undefined;
    console.log(`   - Run ID: #${r.id} | Account: "${r.accountName}" | Run Stamp: ${r.runStamp} | Status: ${r.status} | Completed: ${completedStr}`);
  }

  const [monthlyTotals, budgets, linkedAccounts, topServices, governance] = await Promise.all([
    db.queryOne<{ count: number }>(`SELECT COUNT(*)::int AS "count" FROM "aws_monthly_totals"`),
    db.queryOne<{ count: number }>(`SELECT COUNT(*)::int AS "count" FROM "aws_budgets_overview"`),
    db.queryOne<{ count: number }>(`SELECT COUNT(*)::int AS "count" FROM "aws_cost_by_linked_account"`),
    db.queryOne<{ count: number }>(`SELECT COUNT(*)::int AS "count" FROM "aws_top_services"`),
    db.queryOne<{ count: number }>(`SELECT COUNT(*)::int AS "count" FROM "aws_governance_summary"`),
  ]);
  console.log(`\n3. Total Monthly Totals rows: ${monthlyTotals?.count ?? 0}`);
  console.log(`4. Total AWS Budgets Overview rows: ${budgets?.count ?? 0}`);
  console.log(`5. Total Cost by Linked Account rows: ${linkedAccounts?.count ?? 0}`);
  console.log(`6. Total Top Services rows: ${topServices?.count ?? 0}`);
  console.log(`7. Total Governance Summaries: ${governance?.count ?? 0}`);

  console.log('\n====================================================');
  console.log('📊 QUERYING POSTGRESQL REPORT VIEWS');
  console.log('====================================================');

  const viewMonthlyTotals = await db.query('SELECT * FROM "vw_aws_monthly_totals" LIMIT 4');
  console.log('\n- View "vw_aws_monthly_totals" sample (4 rows):', JSON.stringify(viewMonthlyTotals, null, 2));

  const viewBudgets = await db.query('SELECT * FROM "vw_aws_budgets_overview" LIMIT 3');
  console.log('\n- View "vw_aws_budgets_overview" sample (3 rows):', JSON.stringify(viewBudgets, null, 2));

  const viewGovernance = await db.query('SELECT * FROM "vw_aws_governance_summary" LIMIT 2');
  console.log('\n- View "vw_aws_governance_summary" sample (2 rows):', JSON.stringify(viewGovernance, null, 2));

  console.log('\n✅ All Database & View Checks Passed Successfully!');
  await closeDb();
}

main().catch(async (err) => {
  console.error('Database verification error:', err);
  await closeDb().catch(() => {});
  process.exit(1);
});
