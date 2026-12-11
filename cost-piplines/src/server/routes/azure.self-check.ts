import 'dotenv/config';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import azureRoutes, {
  computeSubscriptionLevelTotalBudget,
  isActiveBudget,
  normalizeMonthlyBudgetLimit,
  resolveBudgetSpend,
  rollUpActiveBudgetsBySubscription,
} from './azure.ts';
import { parseAzureBudgetScope } from '../../fetch_data/sync-azure-budgets.ts';
import inventoryRoutes from './inventory.ts';
import { getCloudAccountsUsage } from '../services/accountBudgetService.ts';
import { db, closeDb, isDbConfigured } from '../db.ts';

function runUnitTests() {
  const now = new Date('2026-11-30T12:00:00Z');

  assert.deepEqual(
    parseAzureBudgetScope(
      '/subscriptions/f1d3adcd-312d-43b6-9ee9-e163fb76b5b1/resourceGroups/NexusIQ/providers/Microsoft.Consumption/budgets/NexusIQBudget'
    ),
    { scopeType: 'RESOURCE_GROUP', resourceGroup: 'NexusIQ' }
  );
  assert.deepEqual(
    parseAzureBudgetScope(
      '/subscriptions/319c1259-ef4a-4685-afd8-12ae3dc337bc/providers/Microsoft.Consumption/budgets/bud-subscription-monthly'
    ),
    { scopeType: 'SUBSCRIPTION', resourceGroup: null }
  );

  assert.equal(normalizeMonthlyBudgetLimit(1200, 'Monthly'), 1200);
  assert.equal(normalizeMonthlyBudgetLimit(1200, 'Annually'), 100);
  assert.equal(normalizeMonthlyBudgetLimit(900, 'Quarterly'), 300);

  assert.equal(
    isActiveBudget({ status: 'BUDGETED', amount: 500, category: 'Cost', endDate: new Date('2027-01-01T00:00:00Z') }, now),
    true
  );
  assert.equal(
    isActiveBudget({ status: 'BUDGETED', amount: 500, category: 'Usage', endDate: new Date('2027-01-01T00:00:00Z') }, now),
    false
  );
  assert.equal(
    isActiveBudget({ status: 'BUDGETED', amount: 500, endDate: new Date('2026-10-01T00:00:00Z') }, now),
    false
  );
  assert.equal(isActiveBudget({ status: 'BUDGETED', amount: 0, endDate: null }, now), false);
  assert.equal(isActiveBudget({ status: 'UNBUDGETED', amount: 500, endDate: null }, now), false);

  const subSpendMap = new Map<string, number>([['sub one', 621043]]);
  const rgSpendMap = new Map<string, number>([['sub one|rg-a', 186923]]);

  // Same sync month prefers Azure currentSpend when populated
  assert.equal(
    resolveBudgetSpend(
      {
        subscriptionId: '/subscriptions/sub-1',
        subscriptionName: 'Sub One',
        scopeType: 'RESOURCE_GROUP',
        resourceGroup: 'rg-a',
        azureCurrentSpend: 190000,
        lastSyncedAt: new Date('2026-11-30T12:00:00Z'),
      },
      { effectiveMonth: '2026-11', subSpendMap, rgSpendMap }
    ),
    190000
  );

  // Rolled-over or historical month routes RG budget to RG table and sub budget to sub table
  assert.equal(
    resolveBudgetSpend(
      {
        subscriptionId: '/subscriptions/sub-1',
        subscriptionName: 'Sub One',
        scopeType: 'RESOURCE_GROUP',
        resourceGroup: 'rg-a',
        azureCurrentSpend: 0,
        lastSyncedAt: new Date('2026-12-01T05:00:00Z'),
      },
      { effectiveMonth: '2026-11', subSpendMap, rgSpendMap }
    ),
    186923
  );
  assert.equal(
    resolveBudgetSpend(
      {
        subscriptionId: '/subscriptions/sub-1',
        subscriptionName: 'Sub One',
        scopeType: 'SUBSCRIPTION',
        resourceGroup: null,
        azureCurrentSpend: 0,
        lastSyncedAt: new Date('2026-12-01T05:00:00Z'),
      },
      { effectiveMonth: '2026-10', subSpendMap, rgSpendMap }
    ),
    621043
  );

  // Subscription-level total ignores RG sub-budgets and prefers Monthly over Annual on same sub
  const subTotal = computeSubscriptionLevelTotalBudget(
    [
      { subscriptionId: '/subscriptions/sub-1', scopeType: 'SUBSCRIPTION', amount: 500000, timeGrain: 'Monthly', status: 'BUDGETED' },
      { subscriptionId: '/subscriptions/sub-1', scopeType: 'RESOURCE_GROUP', amount: 24000, timeGrain: 'Monthly', status: 'BUDGETED' },
      { subscriptionId: '/subscriptions/sub-2', scopeType: 'SUBSCRIPTION', amount: 1000, timeGrain: 'Annually', status: 'BUDGETED' },
      { subscriptionId: '/subscriptions/sub-2', scopeType: 'SUBSCRIPTION', amount: 200000, timeGrain: 'Monthly', status: 'BUDGETED' },
      { subscriptionId: '/subscriptions/sub-3', scopeType: 'RESOURCE_GROUP', amount: 300000, timeGrain: 'Monthly', status: 'BUDGETED' },
    ],
    now
  );
  assert.equal(subTotal, 700000);

  const rolled = rollUpActiveBudgetsBySubscription(
    [
      {
        subscriptionId: '/subscriptions/sub-1',
        subscriptionName: 'Sub One',
        budgetName: 'annual-cap',
        amount: 24000,
        timeGrain: 'Annually',
        endDate: new Date('2027-01-01T00:00:00Z'),
        status: 'BUDGETED',
      },
      {
        subscriptionId: '/subscriptions/sub-1',
        subscriptionName: 'Sub One',
        budgetName: 'monthly-cap',
        amount: 5000,
        timeGrain: 'Monthly',
        endDate: new Date('2027-01-01T00:00:00Z'),
        status: 'BUDGETED',
      },
    ],
    now
  );
  assert.equal(rolled.length, 1);
  assert.equal(rolled[0].monthlyLimit, 5000);

  console.log('✓ Unit tests for scope-aware Azure budgets passed.');
}

async function getJson(baseUrl: string, routePath: string) {
  const res = await fetch(`${baseUrl}${routePath}`);
  const body = await res.json();
  return { status: res.status, body };
}

async function runDbAndRouteTests() {
  if (!isDbConfigured()) {
    console.log('ℹ️ DATABASE_URL not configured; skipping live DB/route self-check.');
    return;
  }

  // 1. DB invariants: zero mixed-status subs, WRONG_TENANT & NOT_FOUND separated, zero recoverable null names
  const budgets = await db.query<{
    subscriptionId: string;
    subscriptionName: string | null;
    status: string;
    scopeType: string;
    resourceGroup: string | null;
    azureCurrentSpend: number | null;
  }>(
    `SELECT
       subscription_id AS "subscriptionId",
       subscription_name AS "subscriptionName",
       status,
       scope_type AS "scopeType",
       resource_group AS "resourceGroup",
       azure_current_spend AS "azureCurrentSpend"
     FROM azure_subscription_budgets`
  );
  const statusBySub = new Map<string, Set<string>>();
  for (const b of budgets) {
    const s = statusBySub.get(b.subscriptionId) || new Set<string>();
    s.add(b.status);
    statusBySub.set(b.subscriptionId, s);
  }
  const mixed = Array.from(statusBySub.entries()).filter(([, s]) => s.size > 1);
  assert.equal(mixed.length, 0, `Found mixed statuses in azure_subscription_budgets: ${JSON.stringify(mixed)}`);

  assert.ok(budgets.some((b) => b.status === 'WRONG_TENANT'), 'Expected WRONG_TENANT rows in DB');
  assert.ok(budgets.some((b) => b.status === 'NOT_FOUND'), 'Expected NOT_FOUND rows in DB');
  assert.ok(budgets.some((b) => b.scopeType === 'RESOURCE_GROUP' && b.resourceGroup), 'Expected RG-scoped rows in DB');
  assert.ok(budgets.some((b) => b.status === 'BUDGETED' && b.azureCurrentSpend !== null), 'Expected azureCurrentSpend populated');

  const nullNameSubIds = [
    ...new Set(budgets.filter((b) => !b.subscriptionName).map((b) => b.subscriptionId)),
  ];
  if (nullNameSubIds.length > 0) {
    const recoverable = await db.query<{ subscriptionId: string; subscriptionName: string | null }>(
      `SELECT subscription_id AS "subscriptionId", subscription_name AS "subscriptionName"
       FROM azure_usage_records
       WHERE subscription_id = ANY($1::text[])
         AND subscription_name IS NOT NULL
         AND is_duplicate_of_earlier_row = FALSE
         AND is_superseded_by_later_row = FALSE`,
      [nullNameSubIds]
    );
    const nonBlankRecoverable = recoverable.filter((r) => r.subscriptionName && r.subscriptionName.trim());
    assert.equal(
      nonBlankRecoverable.length,
      0,
      `Found null subscriptionName in budgets with known usage names: ${JSON.stringify(nonBlankRecoverable)}`
    );
  }

  const app = express();
  app.use(express.json());
  app.use('/api/azure', azureRoutes);
  app.use('/api/inventory', inventoryRoutes);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 2. Dataset schema checks (all 6 fixed datasets)
    for (const ds of [
      'by_region',
      'cost_concentration_pareto',
      'anomaly_flags',
      'new_services_by_month',
      'forecast_next_month',
      'volatility',
    ]) {
      const res = await getJson(baseUrl, `/api/azure/dataset/${ds}`);
      assert.equal(res.status, 200, `${ds} returned ${res.status}`);
      assert.ok(Array.isArray(res.body) && res.body.length > 0, `${ds} should be non-empty array`);
      for (const row of res.body) {
        assert.ok(
          !Object.values(row).some((v) => v === undefined),
          `${ds} returned undefined field value`
        );
      }
    }

    // 3. Governance / Budgets / Unbudgeted invariants across ALL months + default
    const mtRes = await getJson(baseUrl, '/api/azure/dataset/monthly_totals');
    assert.equal(mtRes.status, 200);
    const months = (mtRes.body as Array<{ Month: string }>).map((r) => r.Month).sort();
    assert.ok(months.length > 0, 'monthly_totals must not be empty');
    const latestMonth = months[months.length - 1];

    const gsDefault = await getJson(baseUrl, '/api/azure/dataset/governance_summary');
    const gsLatest = await getJson(baseUrl, `/api/azure/dataset/governance_summary?month=${latestMonth}`);
    assert.deepEqual(gsDefault.body, gsLatest.body, 'governance_summary default must match latest month');

    const boDefault = await getJson(baseUrl, '/api/azure/dataset/budgets_overview');
    const boLatest = await getJson(baseUrl, `/api/azure/dataset/budgets_overview?month=${latestMonth}`);
    assert.deepEqual(boDefault.body, boLatest.body, 'budgets_overview default must match latest month');

    const uaDefault = await getJson(baseUrl, '/api/azure/dataset/unbudgeted_accounts');
    const uaLatest = await getJson(baseUrl, `/api/azure/dataset/unbudgeted_accounts?month=${latestMonth}`);
    assert.deepEqual(uaDefault.body, uaLatest.body, 'unbudgeted_accounts default must match latest month');

    for (const month of months) {
      const gs = await getJson(baseUrl, `/api/azure/dataset/governance_summary?month=${month}`);
      const bo = await getJson(baseUrl, `/api/azure/dataset/budgets_overview?month=${month}`);
      const ua = await getJson(baseUrl, `/api/azure/dataset/unbudgeted_accounts?month=${month}`);

      assert.equal(gs.status, 200);
      assert.equal(bo.status, 200);
      assert.equal(ua.status, 200);

      assert.equal(
        gs.body.budgetedAccounts +
          gs.body.rgOnlyBudgetedAccounts +
          gs.body.unbudgetedAccounts +
          gs.body.permissionDeniedAccounts +
          gs.body.notFoundAccounts,
        gs.body.totalAccounts,
        `governance_summary bucket mismatch for ${month}`
      );

      const boRows = bo.body as Array<Record<string, any>>;
      const uaRows = ua.body as Array<Record<string, any>>;
      const boKeys = boRows.map(
        (r) => `${String(r['Account ID']).toLowerCase()}|${String(r['Scope']).toLowerCase()}|${String(r['Budget Name']).toLowerCase()}`
      );
      assert.equal(boKeys.length, new Set(boKeys).size, `Duplicate budget scope rows in budgets_overview for ${month}`);

      const boIdSet = new Set(boRows.map((r) => String(r['Account ID']).toLowerCase()));
      const boNameSet = new Set(boRows.map((r) => String(r['Linked Account']).toLowerCase()));
      const overlap = uaRows.filter(
        (r) =>
          boIdSet.has(String(r['Account ID']).toLowerCase()) ||
          boNameSet.has(String(r['Linked Account']).toLowerCase())
      );
      assert.equal(overlap.length, 0, `Budgeted/unbudgeted overlap in ${month}: ${JSON.stringify(overlap)}`);

      assert.equal(
        uaRows.length,
        gs.body.unbudgetedAccounts + gs.body.permissionDeniedAccounts + gs.body.notFoundAccounts,
        `unbudgeted_accounts count mismatch in ${month}`
      );
    }

    // 4. Scope-aware accuracy assertions on latest month
    const latestBudgets = boLatest.body as Array<Record<string, any>>;
    const subScoped = latestBudgets.filter((b) => b['Scope Type'] === 'SUBSCRIPTION');
    const rgScoped = latestBudgets.filter((b) => b['Scope Type'] === 'RESOURCE_GROUP');
    assert.ok(subScoped.length >= 14, `Expected >= 14 subscription budgets, got ${subScoped.length}`);
    assert.ok(rgScoped.length >= 30, `Expected >= 30 RG budgets, got ${rgScoped.length}`);

    const msiNexus = latestBudgets.find(
      (b) => b['Linked Account'] === 'MSI' && b['Budget Name'] === 'NexusIQBudget'
    );
    assert.ok(msiNexus, 'Expected MSI NexusIQBudget row');
    assert.equal(msiNexus['Scope'], 'RG: NexusIQ');
    assert.ok(msiNexus['Actual Spend'] > 150000 && msiNexus['Actual Spend'] < 250000, `MSI NexusIQBudget should use RG spend (~184k), got ${msiNexus['Actual Spend']}`);
    assert.equal(msiNexus['Status'], 'On Track');

    const dataPocDl = latestBudgets.find(
      (b) => b['Linked Account'] === 'Data POC (10137-2)' && b['Budget Name'] === 'rg-datalake-datacoe-budget'
    );
    assert.ok(dataPocDl, 'Expected Data POC rg-datalake-datacoe-budget row');
    assert.equal(dataPocDl['Scope'], 'RG: rg-datalake');
    assert.ok(dataPocDl['Actual Spend'] > 200000 && dataPocDl['Actual Spend'] < 500000, `Data POC rg-datalake spend mismatch: ${dataPocDl['Actual Spend']}`);
    assert.equal(dataPocDl['Status'], 'On Track');

    const dataPocAksDev = latestBudgets.find(
      (b) =>
        b['Linked Account'] === 'Data POC (10137-2)' &&
        b['Budget Name'] === 'MC_rg-datalake_datacoe_aks_dev_eastus2_datacoe_budget'
    );
    assert.ok(dataPocAksDev, 'Expected Data POC AKS Dev RG budget row');
    assert.ok(dataPocAksDev['Actual Spend'] > 250000, `Data POC AKS Dev RG spend mismatch: ${dataPocAksDev['Actual Spend']}`);
    assert.ok(['Warning', 'Exceeded'].includes(dataPocAksDev['Status']), `Unexpected AKS Dev status: ${dataPocAksDev['Status']}`);

    const aeronovaAnnual = latestBudgets.find(
      (b) => b['Linked Account'] === 'Aeronova' && b['Budget Name'] === 'Aeronova'
    );
    assert.ok(aeronovaAnnual, 'Expected Aeronova annual budget row');
    assert.equal(aeronovaAnnual['Time Grain'], 'Annually');
    assert.equal(aeronovaAnnual['Budget Limit'], 1000);

    // 5. Historical month (2026-10) RG budget resolution pulls from azure_report_by_resource_group
    const boOct = await getJson(baseUrl, '/api/azure/dataset/budgets_overview?month=2026-10');
    assert.equal(boOct.status, 200);
    const msiNexusOct = (boOct.body as Array<Record<string, any>>).find(
      (b) => b['Linked Account'] === 'MSI' && b['Budget Name'] === 'NexusIQBudget'
    );
    assert.ok(msiNexusOct, 'Expected MSI NexusIQBudget in 2026-10');
    assert.notEqual(
      msiNexusOct['Actual Spend'],
      msiNexus['Actual Spend'],
      'Historical month should pull from azure_report_by_resource_group rather than repeating latest Azure currentSpend'
    );

    // 6. Linked accounts & subscription detail
    const la = await getJson(baseUrl, `/api/azure/linked-accounts?month=${latestMonth}`);
    assert.equal(la.status, 200);
    const laAccounts = la.body.accounts as Array<any>;
    const drivers = new Set(laAccounts.map((a) => a.topCostDriver));
    assert.ok(drivers.size > 1, 'linked-accounts topCostDriver must vary per subscription');
    const subPathIds = laAccounts
      .map((a) => String(a.linkedAccountId))
      .filter((id) => id.startsWith('/subscriptions/'));
    assert.equal(subPathIds.length, new Set(subPathIds.map((id) => id.toLowerCase())).size, 'Duplicate /subscriptions/ IDs in linked-accounts');

    const msFabric = await getJson(
      baseUrl,
      `/api/azure/linked-accounts/${encodeURIComponent('/subscriptions/f4a93de3-431e-41c7-a854-adf5ba7e9f9d')}?month=${latestMonth}`
    );
    assert.equal(msFabric.status, 200);
    const svcs = (msFabric.body.liveAzure?.services || []) as Array<any>;
    assert.ok(svcs.length > 0 && svcs.every((s) => s.previousCost !== undefined && s.momChangePercent !== undefined));

    const zeroSpendAcc = laAccounts.find((a) => a.currentSpend === 0);
    assert.ok(zeroSpendAcc, 'Expected at least one zero-spend subscription in latest month');
    const zeroDetail = await getJson(
      baseUrl,
      `/api/azure/linked-accounts/${encodeURIComponent(zeroSpendAcc.linkedAccountId)}?month=${latestMonth}`
    );
    assert.equal(zeroDetail.status, 200);
    assert.equal(zeroDetail.body.financials.currentSpend, 0, 'Zero-spend sub must not fall back to historical spend');

    // 7. Inventory Azure mapping & MoM
    const inv = await getJson(baseUrl, `/api/inventory?cloud=azure&month=${latestMonth}`);
    assert.equal(inv.status, 200);
    const invItems = (inv.body.data || []) as Array<any>;
    assert.ok(invItems.length > 0, 'Inventory should return Azure resources');
    assert.ok(new Set(invItems.map((i) => i.accountOrSubscription)).size > 1, 'Inventory should preserve distinct subscriptions');
    assert.ok(new Set(invItems.map((i) => i.momChangePercent)).size > 1, 'Inventory MoM should not be hardcoded');

    // 8. POST /api/azure/budgets/sync registration
    const hasSyncRoute = (azureRoutes as any).stack.some(
      (l: any) => l.route?.path === '/budgets/sync' && l.route?.methods?.post
    );
    assert.equal(hasSyncRoute, true, 'POST /api/azure/budgets/sync must be registered');

    // 9. accountBudgetService sibling check (must not stamp 264a9a65-... onto Service now)
    const azureUsage = await getCloudAccountsUsage('azure', latestMonth);
    const serviceNow = azureUsage.find((a) => a.accountName.toLowerCase() === 'service now');
    if (serviceNow) {
      assert.notEqual(
        serviceNow.accountId.toLowerCase(),
        '264a9a65-67ad-4a39-b124-c41d21aee101',
        'Service now must not receive Migration defaultGuid'
      );
      assert.equal(
        serviceNow.accountId.toLowerCase(),
        '/subscriptions/de9a6927-f3e3-45e4-9ee4-928d6294c975'
      );
    }

    console.log(`✓ All live DB & scope-aware Azure API assertions passed across ${months.length} months.`);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      (server as any).closeAllConnections?.();
    });
    await closeDb();
  }
}

runUnitTests();
runDbAndRouteTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('✗ Azure self-check failed:', err);
    process.exit(1);
  });
