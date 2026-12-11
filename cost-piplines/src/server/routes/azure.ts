import { Router, Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, isDbConfigured } from '../db.ts';
import { categorizeAzureService } from './azure-categories.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const router = Router();
let isBudgetSyncRunning = false;

const ACTIVE_USAGE_SQL = `
  u.is_duplicate_of_earlier_row = FALSE
  AND u.is_superseded_by_later_row = FALSE
  AND (u.ingestion_run_id IS NULL OR r.status = 'success')
`;

async function getAllSubscriptionBudgets(whereClause = '', params: any[] = [], orderBy = '') {
  return db.query<{
    id: number;
    subscriptionId: string;
    subscriptionName: string | null;
    budgetName: string | null;
    budgetResourceId: string;
    scopeType: string;
    resourceGroup: string | null;
    category: string;
    filterJson: string | null;
    amount: number | null;
    azureCurrentSpend: number | null;
    azureForecastSpend: number | null;
    currency: string;
    timeGrain: string;
    startDate: Date | null;
    endDate: Date | null;
    thresholds: string | null;
    contactEmails: string | null;
    status: string;
    errorMessage: string | null;
    lastSyncedAt: Date;
  }>(
    `SELECT
       id,
       subscription_id AS "subscriptionId",
       subscription_name AS "subscriptionName",
       budget_name AS "budgetName",
       budget_resource_id AS "budgetResourceId",
       scope_type AS "scopeType",
       resource_group AS "resourceGroup",
       category,
       filter_json AS "filterJson",
       amount,
       azure_current_spend AS "azureCurrentSpend",
       azure_forecast_spend AS "azureForecastSpend",
       currency,
       time_grain AS "timeGrain",
       start_date AS "startDate",
       end_date AS "endDate",
       thresholds,
       contact_emails AS "contactEmails",
       status,
       error_message AS "errorMessage",
       last_synced_at AS "lastSyncedAt"
     FROM azure_subscription_budgets
     ${whereClause}
     ${orderBy}`,
    params
  );
}

function normKey(v?: string | null): string {
  return (v || '').trim().toLowerCase();
}

function getLatestMonth(rows: Array<{ month: string }>): string {
  const months = [...new Set(rows.map((r) => r.month).filter(Boolean))].sort();
  return months[months.length - 1] || '';
}

export function normalizeMonthlyBudgetLimit(amount: number, timeGrain?: string | null): number {
  const grain = (timeGrain || 'Monthly').trim().toLowerCase();
  if (grain === 'annually' || grain === 'annual') return amount / 12;
  if (grain === 'quarterly') return amount / 3;
  return amount;
}

export function isActiveBudget(
  b: { status: string; endDate?: Date | null; amount?: any; category?: string | null },
  now = new Date()
): boolean {
  return (
    b.status === 'BUDGETED' &&
    Number(b.amount || 0) > 0 &&
    (!b.endDate || new Date(b.endDate) >= now) &&
    (!b.category || b.category.trim().toLowerCase() === 'cost')
  );
}

export function resolveBudgetSpend(
  b: {
    subscriptionId: string;
    subscriptionName?: string | null;
    scopeType?: string | null;
    resourceGroup?: string | null;
    azureCurrentSpend?: any;
    lastSyncedAt?: Date | string | null;
  },
  ctx: {
    effectiveMonth: string;
    subSpendMap: Map<string, number>;
    rgSpendMap: Map<string, number>;
  }
): number {
  const syncMonth = b.lastSyncedAt ? new Date(b.lastSyncedAt).toISOString().slice(0, 7) : '';
  if (
    ctx.effectiveMonth &&
    syncMonth === ctx.effectiveMonth &&
    b.azureCurrentSpend !== null &&
    b.azureCurrentSpend !== undefined
  ) {
    return Number(b.azureCurrentSpend);
  }
  if (b.scopeType === 'RESOURCE_GROUP' && b.resourceGroup) {
    const rg = normKey(b.resourceGroup);
    return (
      ctx.rgSpendMap.get(`${normKey(b.subscriptionName)}|${rg}`) ??
      ctx.rgSpendMap.get(`${normKey(b.subscriptionId)}|${rg}`) ??
      0
    );
  }
  return (
    ctx.subSpendMap.get(normKey(b.subscriptionId)) ??
    ctx.subSpendMap.get(normKey(b.subscriptionName)) ??
    0
  );
}

// Compute subscription-level total budget without double-counting RG sub-budgets or stacking Annual+Monthly caps on one sub
export function computeSubscriptionLevelTotalBudget<
  T extends {
    subscriptionId: string;
    scopeType?: string | null;
    amount?: any;
    timeGrain?: string | null;
    endDate?: Date | null;
    status: string;
    category?: string | null;
  },
>(budgets: T[], now = new Date()): number {
  const bySub = new Map<string, Array<{ amount: number; isMonthly: boolean }>>();
  for (const b of budgets) {
    if (!isActiveBudget(b, now) || b.scopeType === 'RESOURCE_GROUP') continue;
    const subKey = normKey(b.subscriptionId);
    const list = bySub.get(subKey) || [];
    list.push({
      amount: Number(b.amount || 0),
      isMonthly: (b.timeGrain || 'Monthly').trim().toLowerCase() === 'monthly',
    });
    bySub.set(subKey, list);
  }

  let total = 0;
  for (const list of bySub.values()) {
    const monthly = list.filter((x) => x.isMonthly).map((x) => x.amount);
    total += monthly.length > 0 ? Math.max(...monthly) : Math.max(...list.map((x) => x.amount));
  }
  return total;
}

// ponytail: azure_subscription_budgets has no scope/RG/tag filter metadata, so rolling up to the highest monthly-normalized active cap per subscription avoids multiplying whole-subscription spend across N sub-budgets until scope-level matching is added.
export function rollUpActiveBudgetsBySubscription<
  T extends {
    subscriptionId: string;
    subscriptionName?: string | null;
    budgetName?: string | null;
    amount?: any;
    timeGrain?: string | null;
    endDate?: Date | null;
    status: string;
    errorMessage?: string | null;
  },
>(budgets: T[], now = new Date()) {
  const grouped = new Map<
    string,
    {
      subscriptionId: string;
      subscriptionName: string | null;
      primaryBudgetName: string;
      monthlyLimit: number;
      budgetCount: number;
      status: string;
      errorMessage: string | null;
    }
  >();

  for (const b of budgets) {
    if (!isActiveBudget(b, now)) continue;
    const monthlyLimit = normalizeMonthlyBudgetLimit(Number(b.amount || 0), b.timeGrain);
    const key = normKey(b.subscriptionId);
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, {
        subscriptionId: b.subscriptionId,
        subscriptionName: b.subscriptionName ?? null,
        primaryBudgetName: b.budgetName || 'Default Budget',
        monthlyLimit,
        budgetCount: 1,
        status: b.status,
        errorMessage: b.errorMessage ?? null,
      });
    } else {
      existing.budgetCount += 1;
      if (!existing.subscriptionName && b.subscriptionName) {
        existing.subscriptionName = b.subscriptionName;
      }
      if (monthlyLimit > existing.monthlyLimit) {
        existing.monthlyLimit = monthlyLimit;
        existing.primaryBudgetName = b.budgetName || existing.primaryBudgetName;
      }
    }
  }

  return Array.from(grouped.values()).map((entry) => ({
    ...entry,
    budgetName:
      entry.budgetCount > 1
        ? `${entry.primaryBudgetName} (+${entry.budgetCount - 1} more)`
        : entry.primaryBudgetName,
  }));
}

async function getLatestAzureReportRun() {
  if (!isDbConfigured()) return null;
  const latestRun = await db.queryOne<{ id: number; runStamp: string; status: string }>(
    `SELECT id, run_stamp AS "runStamp", status
     FROM azure_report_runs
     WHERE status = 'success'
     ORDER BY id DESC
     LIMIT 1`
  );
  if (latestRun) return latestRun;
  return db.queryOne<{ id: number; runStamp: string; status: string }>(
    `SELECT id, run_stamp AS "runStamp", status
     FROM azure_report_runs
     ORDER BY id DESC
     LIMIT 1`
  );
}

// 1. Get Azure accounts / subscriptions
router.get('/accounts', async (req: Request, res: Response) => {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({ error: 'DATABASE_NOT_CONFIGURED', message: 'PostgreSQL connection not initialized.' });
    }
    const latestRun = await getLatestAzureReportRun();
    if (latestRun) {
      const subscriptions = await db.query<{ subscription: string; cost: number }>(
        `SELECT subscription, MAX(cost) AS cost
         FROM azure_report_by_subscription
         WHERE report_run_id = $1
         GROUP BY subscription
         ORDER BY cost DESC`,
        [latestRun.id]
      );
      if (subscriptions.length > 0) {
        const formatted = subscriptions.map((s, idx) => ({
          id: `account-${idx + 1}`,
          name: s.subscription,
          accountId: s.subscription,
          accountName: s.subscription,
          path: idx === 0 ? '/data/azure' : `/data/azure/accounts/account-${idx + 1}`,
        }));
        return res.json(formatted);
      }
    }
    // Fallback default
    res.json([
      {
        id: 'account-1',
        name: 'Azure Subscription 1 (Primary)',
        accountId: 'da60cf86-4c9b-4a5c-b60d-ffcfff067740',
        accountName: 'Azure Primary',
        path: '/data/azure',
      },
    ]);
  } catch (err: any) {
    console.error('Error fetching Azure accounts:', err.message);
    res.status(500).json({ error: 'DB_ERROR', message: err.message });
  }
});

// 7b. Trigger live Azure Budgets synchronization
router.post('/budgets/sync', async (_req: Request, res: Response) => {
  if (isBudgetSyncRunning) {
    return res.status(409).json({
      ok: false,
      error: 'SYNC_IN_PROGRESS',
      message: 'Azure budget synchronization is already running.',
    });
  }

  isBudgetSyncRunning = true;
  try {
    const { syncAzureBudgets } = await import('../../fetch_data/sync-azure-budgets.ts');
    const result = await syncAzureBudgets();
    return res.json({ ok: true, ...result });
  } catch (err: any) {
    console.error('Error syncing Azure budgets:', err);
    return res.status(500).json({ ok: false, error: 'SYNC_FAILED', message: err.message });
  } finally {
    isBudgetSyncRunning = false;
  }
});

// 8. Dynamic Azure Dataset endpoint (returns data shaped for dashboard components)
router.get('/dataset/:filename', async (req: Request, res: Response) => {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({ error: 'DATABASE_NOT_CONFIGURED' });
    }

    const rawFilename = req.params.filename || '';
    const cleanFilename = rawFilename
      .toLowerCase()
      .replace(/\.csv$/, '')
      .replace(/\.json$/, '');
    const normalized = cleanFilename.replace(/^(azure_usage_|azure_)/, '');
    const targetMonth = req.query.month ? String(req.query.month).trim() : null;

    const latestRun = await getLatestAzureReportRun();
    if (!latestRun) {
      return res.status(404).json({ error: 'NO_AZURE_RUN_FOUND' });
    }

    const reportRunId = latestRun.id;

    switch (normalized) {
      case 'monthly_totals':
      case 'monthly_totals_last_6_months': {
        const records = await db.query<{ month: string; totalCost: number }>(
          `SELECT month, total_cost AS "totalCost"
           FROM azure_report_monthly_totals
           WHERE report_run_id = $1
           ORDER BY month ASC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          'Total Cost': Number(r.totalCost),
        }));
        return res.json(mapped);
      }

      case 'kpis_by_month': {
        const records = await db.query<{
          month: string;
          totalCost: number;
          topSubscription: string | null;
          topSubscriptionCost: number | null;
          topService: string | null;
          topServiceCost: number | null;
          subscriptions: number;
          resourceGroups: number;
        }>(
          `SELECT
             month,
             total_cost AS "totalCost",
             top_subscription AS "topSubscription",
             top_subscription_cost AS "topSubscriptionCost",
             top_service AS "topService",
             top_service_cost AS "topServiceCost",
             subscriptions,
             resource_groups AS "resourceGroups"
           FROM azure_report_kpis_by_month
           WHERE report_run_id = $1
           ORDER BY month ASC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          'Total Cost': Number(r.totalCost),
          'Top Subscription': r.topSubscription || '',
          'Top Subscription Cost': r.topSubscriptionCost !== null ? Number(r.topSubscriptionCost) : '',
          'Top Customer': r.topSubscription || '',
          'Top Customer Cost': r.topSubscriptionCost !== null ? Number(r.topSubscriptionCost) : '',
          'Top Service': r.topService || '',
          'Top Service Cost': r.topServiceCost !== null ? Number(r.topServiceCost) : '',
          'Top Product': r.topService || '',
          'Top Product Cost': r.topServiceCost !== null ? Number(r.topServiceCost) : '',
          Subscriptions: r.subscriptions,
          'Resource Groups': r.resourceGroups,
        }));
        return res.json(mapped);
      }

      case 'mom_change': {
        const records = await db.query<{
          month: string;
          totalCost: number;
          previousMonthCost: number | null;
          momPercentChange: number | null;
        }>(
          `SELECT
             month,
             total_cost AS "totalCost",
             previous_month_cost AS "previousMonthCost",
             mom_percent_change AS "momPercentChange"
           FROM azure_report_mom_change
           WHERE report_run_id = $1
           ORDER BY month ASC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          'Total Cost': Number(r.totalCost),
          'Previous Month Cost': r.previousMonthCost !== null ? Number(r.previousMonthCost) : '',
          'MoM % Change': r.momPercentChange !== null ? Number(r.momPercentChange) : '',
        }));
        return res.json(mapped);
      }

      case 'by_service': {
        const records = await db.query<{ month: string; consumedService: string; cost: number }>(
          `SELECT month, consumed_service AS "consumedService", cost
           FROM azure_report_by_service
           WHERE report_run_id = $1
           ORDER BY cost DESC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          ConsumedService: r.consumedService,
          Service: r.consumedService,
          Cost: Number(r.cost),
        }));
        return res.json(mapped);
      }

      case 'by_subscription': {
        const records = await db.query<{ month: string; subscription: string; cost: number }>(
          `SELECT month, subscription, cost
           FROM azure_report_by_subscription
           WHERE report_run_id = $1
           ORDER BY cost DESC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          Subscription: r.subscription,
          Cost: Number(r.cost),
        }));
        return res.json(mapped);
      }

      case 'top_resources': {
        const records = await db.query<{
          month: string;
          resourceName: string;
          resourceGroup: string;
          service: string;
          cost: number;
        }>(
          `SELECT
             month,
             resource_name AS "resourceName",
             resource_group AS "resourceGroup",
             service,
             cost
           FROM azure_report_top_resources
           WHERE report_run_id = $1
           ORDER BY cost DESC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          ResourceName: r.resourceName,
          ResourceGroup: r.resourceGroup,
          Service: r.service,
          Cost: Number(r.cost),
        }));
        return res.json(mapped);
      }

      case 'by_pricing_model': {
        const records = await db.query<{ month: string; pricingModel: string; cost: number }>(
          `SELECT month, pricing_model AS "pricingModel", cost
           FROM azure_report_by_pricing_model
           WHERE report_run_id = $1
           ORDER BY month ASC, cost DESC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          PricingModel: r.pricingModel,
          Cost: Number(r.cost),
        }));
        return res.json(mapped);
      }

      case 'top_meters': {
        const records = await db.query<{
          month: string;
          meter: string;
          category: string;
          service: string;
          resourceGroup: string;
          cost: number;
        }>(
          `SELECT
             month,
             meter,
             category,
             service,
             resource_group AS "resourceGroup",
             cost
           FROM azure_report_top_meters
           WHERE report_run_id = $1
           ORDER BY cost DESC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          Meter: r.meter,
          MeterName: r.meter,
          Category: r.category,
          MeterCategory: r.category,
          Service: r.service,
          ResourceGroup: r.resourceGroup,
          Cost: Number(r.cost),
        }));
        return res.json(mapped);
      }

      case 'by_resource_group': {
        const records = await db.query<{ month: string; resourceGroup: string; cost: number }>(
          `SELECT month, resource_group AS "resourceGroup", cost
           FROM azure_report_by_resource_group
           WHERE report_run_id = $1
           ORDER BY cost DESC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          ResourceGroup: r.resourceGroup,
          Cost: Number(r.cost),
        }));
        return res.json(mapped);
      }

      case 'by_charge_type': {
        const records = await db.query<{ month: string; chargeType: string; cost: number }>(
          `SELECT month, charge_type AS "chargeType", cost
           FROM azure_report_by_charge_type
           WHERE report_run_id = $1
           ORDER BY month ASC, cost DESC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          ChargeType: r.chargeType,
          Cost: Number(r.cost),
        }));
        return res.json(mapped);
      }

      case 'by_region': {
        const records = await db.query<{ month: string; region: string; cost: number }>(
          `SELECT month, region, cost
           FROM azure_report_by_region
           WHERE report_run_id = $1
           ORDER BY cost DESC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          ResourceLocation: r.region,
          Region: r.region,
          Cost: Number(r.cost),
        }));
        return res.json(mapped);
      }

      case 'credit_eligibility': {
        const records = await db.query<{ month: string; creditEligible: string; cost: number }>(
          `SELECT month, credit_eligible AS "creditEligible", cost
           FROM azure_report_credit_eligibility
           WHERE report_run_id = $1
           ORDER BY month ASC, cost DESC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          CreditEligible: r.creditEligible,
          Cost: Number(r.cost),
        }));
        return res.json(mapped);
      }

      case 'cost_concentration_pareto': {
        const records = await db.query<{
          service: string;
          totalCost: number;
          percentOfTotal: number;
          cumulativePercent: number;
          rank: number;
        }>(
          `SELECT
             service,
             total_cost AS "totalCost",
             percent_of_total AS "percentOfTotal",
             cumulative_percent AS "cumulativePercent",
             rank
           FROM azure_report_cost_concentration_pareto
           WHERE report_run_id = $1
           ORDER BY rank ASC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Service: r.service,
          Cost: Number(r.totalCost),
          'Share %': Number(r.percentOfTotal),
          'Cumulative %': Number(r.cumulativePercent),
          Rank: r.rank,
        }));
        return res.json(mapped);
      }

      case 'anomaly_flags': {
        const records = await db.query<{
          month: string;
          totalCost: number;
          rollingAvg: number | null;
          differencePercent: number | null;
          thresholdPercent: number;
          isAnomaly: boolean;
        }>(
          `SELECT
             month,
             total_cost AS "totalCost",
             rolling_avg AS "rollingAvg",
             difference_percent AS "differencePercent",
             threshold_percent AS "thresholdPercent",
             is_anomaly AS "isAnomaly"
           FROM azure_report_anomaly_flags
           WHERE report_run_id = $1
           ORDER BY month DESC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          'Total Cost': Number(r.totalCost),
          'Rolling Avg': r.rollingAvg !== null ? Number(r.rollingAvg) : null,
          'Difference %': r.differencePercent !== null ? Number(r.differencePercent) : null,
          'Threshold %': Number(r.thresholdPercent),
          'Is Anomaly': r.isAnomaly,
        }));
        return res.json(mapped);
      }

      case 'new_services_by_month': {
        const records = await db.query<{ month: string; newService: string }>(
          `SELECT month, new_service AS "newService"
           FROM azure_report_new_services_by_month
           WHERE report_run_id = $1
           ORDER BY month DESC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          Service: r.newService,
          'New Service': r.newService,
        }));
        return res.json(mapped);
      }

      case 'forecast_next_month': {
        const records = await db.query<{ method: string; forecastedTotalCost: number }>(
          `SELECT method, forecasted_total_cost AS "forecastedTotalCost"
           FROM azure_report_forecast_next_month
           WHERE report_run_id = $1
           ORDER BY id ASC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Method: r.method,
          'Forecasted Cost': Number(r.forecastedTotalCost),
        }));
        return res.json(mapped);
      }

      case 'volatility': {
        const records = await db.query<{
          service: string;
          mean: number;
          stdDev: number;
          coefficientOfVariationPercent: number;
        }>(
          `SELECT
             service,
             mean,
             std_dev AS "stdDev",
             coefficient_of_variation_percent AS "coefficientOfVariationPercent"
           FROM azure_report_volatility
           WHERE report_run_id = $1
           ORDER BY coefficient_of_variation_percent DESC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Service: r.service,
          'Mean Cost': Number(r.mean),
          'Std Dev': Number(r.stdDev),
          'Coeff of Variation %': Number(r.coefficientOfVariationPercent),
        }));
        return res.json(mapped);
      }

      case 'category_monthly_costs': {
        const records = await db.query<{ month: string; consumedService: string; cost: number }>(
          `SELECT month, consumed_service AS "consumedService", cost
           FROM azure_report_by_service
           WHERE report_run_id = $1
           ORDER BY month ASC`,
          [reportRunId]
        );
        const categoryMap = new Map<string, number>();
        for (const r of records) {
          const category = categorizeAzureService(r.consumedService);
          const key = `${r.month}|${category}`;
          categoryMap.set(key, (categoryMap.get(key) || 0) + Number(r.cost));
        }
        const mapped = Array.from(categoryMap.entries()).map(([key, cost]) => {
          const [month, category] = key.split('|');
          return {
            Month: month,
            Category: category,
            Cost: Math.round(cost * 100) / 100,
          };
        });
        return res.json(mapped);
      }

      case 'governance_summary': {
        const [activeSubRecords, budgets] = await Promise.all([
          db.query<{ month: string; subscription: string; cost: number }>(
            `SELECT month, subscription, cost
             FROM azure_report_by_subscription
             WHERE report_run_id = $1
             ORDER BY cost DESC`,
            [reportRunId]
          ),
          getAllSubscriptionBudgets(),
        ]);

        const effectiveMonth = targetMonth || getLatestMonth(activeSubRecords);
        const monthSubRecords = activeSubRecords.filter(
          (s) => !effectiveMonth || s.month === effectiveMonth
        );
        const distinctMonthSubs = [
          ...new Set(
            (monthSubRecords.length > 0 ? monthSubRecords : activeSubRecords).map(
              (s) => s.subscription
            )
          ),
        ];
        const currentMonthSpend = monthSubRecords.reduce(
          (sum, s) => sum + Number(s.cost),
          0
        );

        const activeBudgets = budgets.filter((b) => isActiveBudget(b));
        const subBudgetedSubIds = new Set<string>();
        const subBudgetedKeySet = new Set<string>();
        const allBudgetedSubIds = new Set<string>();
        const rgOnlyBudgetedKeySet = new Set<string>();

        for (const b of activeBudgets) {
          allBudgetedSubIds.add(normKey(b.subscriptionId));
          if (b.scopeType !== 'RESOURCE_GROUP') {
            subBudgetedSubIds.add(normKey(b.subscriptionId));
            subBudgetedKeySet.add(normKey(b.subscriptionId));
            if (b.subscriptionName) subBudgetedKeySet.add(normKey(b.subscriptionName));
          }
        }

        for (const b of activeBudgets) {
          if (b.scopeType !== 'RESOURCE_GROUP') continue;
          const subIdKey = normKey(b.subscriptionId);
          if (subBudgetedSubIds.has(subIdKey)) continue;
          rgOnlyBudgetedKeySet.add(subIdKey);
          if (b.subscriptionName) rgOnlyBudgetedKeySet.add(normKey(b.subscriptionName));
        }

        const wrongTenantKeySet = new Set<string>();
        const permDeniedKeySet = new Set<string>();
        const notFoundKeySet = new Set<string>();
        for (const b of budgets) {
          const subIdKey = normKey(b.subscriptionId);
          if (allBudgetedSubIds.has(subIdKey)) continue;
          const keys = [subIdKey, normKey(b.subscriptionName)].filter(Boolean);
          if (b.status === 'WRONG_TENANT') {
            keys.forEach((k) => wrongTenantKeySet.add(k));
          } else if (b.status === 'PERMISSION_DENIED' || b.status === 'ERROR') {
            keys.forEach((k) => permDeniedKeySet.add(k));
          } else if (b.status === 'NOT_FOUND') {
            keys.forEach((k) => notFoundKeySet.add(k));
          }
        }

        let subBudgetedInMonth = 0;
        let rgOnlyBudgetedInMonth = 0;
        let wrongTenantInMonth = 0;
        let permDeniedOnlyInMonth = 0;
        let notFoundInMonth = 0;
        let unbudgetedInMonth = 0;

        for (const sub of distinctMonthSubs) {
          const k = normKey(sub);
          if (subBudgetedKeySet.has(k)) subBudgetedInMonth++;
          else if (rgOnlyBudgetedKeySet.has(k)) rgOnlyBudgetedInMonth++;
          else if (wrongTenantKeySet.has(k)) wrongTenantInMonth++;
          else if (permDeniedKeySet.has(k)) permDeniedOnlyInMonth++;
          else if (notFoundKeySet.has(k)) notFoundInMonth++;
          else unbudgetedInMonth++;
        }

        const totalBudgetAmount = computeSubscriptionLevelTotalBudget(activeBudgets);

        return res.json({
          rootAccount: {
            id: 'azure-root',
            name: 'Azure Subscriptions (Consolidated)',
            accountId: 'azure-root',
          },
          selectedMonth: effectiveMonth,
          totalAccounts: distinctMonthSubs.length,
          budgetedAccounts: subBudgetedInMonth,
          rgOnlyBudgetedAccounts: rgOnlyBudgetedInMonth,
          unbudgetedAccounts: unbudgetedInMonth,
          permissionDeniedAccounts: permDeniedOnlyInMonth + wrongTenantInMonth,
          wrongTenantAccounts: wrongTenantInMonth,
          notFoundAccounts: notFoundInMonth,
          totalBudgetedSpend: Math.round(totalBudgetAmount * 100) / 100,
          activeSpend: Math.round(currentMonthSpend * 100) / 100,
          currency: 'INR',
        });
      }

      case 'budgets_overview': {
        const [budgets, allSubRecords, allRgRecords] = await Promise.all([
          getAllSubscriptionBudgets(`WHERE status = 'BUDGETED'`, [], `ORDER BY amount DESC`),
          db.query<{ month: string; subscription: string; cost: number }>(
            `SELECT month, subscription, cost
             FROM azure_report_by_subscription
             WHERE report_run_id = $1`,
            [reportRunId]
          ),
          db.query<{ month: string; subscription: string; resourceGroup: string; cost: number }>(
            `SELECT month, subscription, resource_group AS "resourceGroup", cost
             FROM azure_report_by_resource_group
             WHERE report_run_id = $1`,
            [reportRunId]
          ),
        ]);

        const effectiveMonth = targetMonth || getLatestMonth(allSubRecords);

        const subSpendMap = new Map<string, number>();
        for (const s of allSubRecords) {
          if (effectiveMonth && s.month !== effectiveMonth) continue;
          const k = normKey(s.subscription);
          subSpendMap.set(k, (subSpendMap.get(k) || 0) + Number(s.cost));
        }

        const rgSpendMap = new Map<string, number>();
        for (const r of allRgRecords) {
          if (effectiveMonth && r.month !== effectiveMonth) continue;
          const k = `${normKey(r.subscription)}|${normKey(r.resourceGroup)}`;
          rgSpendMap.set(k, (rgSpendMap.get(k) || 0) + Number(r.cost));
        }

        const activeBudgets = budgets
          .filter((b) => isActiveBudget(b))
          .sort((a, b) => {
            const diff = Number(b.amount || 0) - Number(a.amount || 0);
            if (diff !== 0) return diff;
            if (a.scopeType === b.scopeType) return 0;
            return a.scopeType === 'SUBSCRIPTION' ? -1 : 1;
          });

        const mapped = activeBudgets.map((b) => {
          const actualSpend = resolveBudgetSpend(b, {
            effectiveMonth,
            subSpendMap,
            rgSpendMap,
          });
          const limit = Number(b.amount || 0);
          const percentUsed = limit > 0 ? Math.round((actualSpend / limit) * 1000) / 10 : 0;
          const isRg = b.scopeType === 'RESOURCE_GROUP' && Boolean(b.resourceGroup);
          const syncMonth = b.lastSyncedAt ? new Date(b.lastSyncedAt).toISOString().slice(0, 7) : '';

          let status = 'On Track';
          if (percentUsed > 100) {
            status = 'Exceeded';
          } else if (percentUsed >= 80) {
            status = 'Warning';
          }

          return {
            'Linked Account': b.subscriptionName || b.subscriptionId,
            'Account ID': b.subscriptionId,
            'Budget Name': b.budgetName || 'Default Budget',
            'Scope Type': isRg ? 'RESOURCE_GROUP' : 'SUBSCRIPTION',
            Scope: isRg ? `RG: ${b.resourceGroup}` : 'Subscription',
            'Resource Group': b.resourceGroup || '',
            'Time Grain': b.timeGrain || 'Monthly',
            'Budget Limit': Math.round(limit * 100) / 100,
            'Actual Spend': Math.round(actualSpend * 100) / 100,
            'Forecast Spend':
              effectiveMonth &&
              syncMonth === effectiveMonth &&
              b.azureForecastSpend !== null &&
              b.azureForecastSpend !== undefined
                ? Math.round(Number(b.azureForecastSpend) * 100) / 100
                : null,
            '% Utilized': percentUsed,
            Status: status,
            'Permission Error': b.errorMessage || '',
          };
        });

        return res.json(mapped);
      }

      case 'unbudgeted_accounts': {
        const [budgets, allSubRecords] = await Promise.all([
          getAllSubscriptionBudgets(),
          db.query<{ month: string; subscription: string; cost: number }>(
            `SELECT month, subscription, cost
             FROM azure_report_by_subscription
             WHERE report_run_id = $1
             ORDER BY cost DESC`,
            [reportRunId]
          ),
        ]);

        const effectiveMonth = targetMonth || getLatestMonth(allSubRecords);
        const activeSubRecords = allSubRecords.filter(
          (s) => !effectiveMonth || s.month === effectiveMonth
        );

        const activeBudgets = budgets.filter((b) => isActiveBudget(b));
        const budgetedKeys = new Set<string>();
        const budgetedSubIds = new Set<string>();
        for (const b of activeBudgets) {
          if (b.subscriptionId) {
            budgetedSubIds.add(normKey(b.subscriptionId));
            budgetedKeys.add(normKey(b.subscriptionId));
          }
          if (b.subscriptionName) budgetedKeys.add(normKey(b.subscriptionName));
        }

        const issueMap = new Map<string, { status: string; errorMessage: string }>();
        const subIdByName = new Map<string, string>();
        for (const b of budgets) {
          if (b.subscriptionName && b.subscriptionId && !subIdByName.has(normKey(b.subscriptionName))) {
            subIdByName.set(normKey(b.subscriptionName), b.subscriptionId);
          }
          const subIdKey = normKey(b.subscriptionId);
          if (budgetedSubIds.has(subIdKey)) continue;

          let uiStatus = '';
          if (b.status === 'WRONG_TENANT') uiStatus = 'Wrong Tenant';
          else if (b.status === 'NOT_FOUND') uiStatus = 'Not Found';
          else if (b.status === 'PERMISSION_DENIED' || b.status === 'ERROR') uiStatus = 'Permission Denied';
          if (!uiStatus) continue;

          const entry = { status: uiStatus, errorMessage: b.errorMessage || '' };
          if (subIdKey) issueMap.set(subIdKey, entry);
          if (b.subscriptionName) issueMap.set(normKey(b.subscriptionName), entry);
        }

        const mapped = activeSubRecords
          .filter((s) => !budgetedKeys.has(normKey(s.subscription)))
          .map((s) => {
            const k = normKey(s.subscription);
            const issue = issueMap.get(k);
            return {
              'Linked Account': s.subscription,
              'Account ID': subIdByName.get(k) || s.subscription,
              Cost: Math.round(Number(s.cost) * 100) / 100,
              Status: issue ? issue.status : 'Unbudgeted',
              'Error Message':
                issue?.errorMessage || 'No active Azure budget defined for this subscription.',
            };
          });

        return res.json(mapped);
      }

      default:
        return res.status(404).json({ error: `Dataset ${cleanFilename} not found` });
    }
  } catch (err: any) {
    console.error(`Error serving Azure dataset ${req.params.filename}:`, err.message);
    res.status(500).json({ error: 'DB_QUERY_ERROR', message: err.message });
  }
});

// 9. List all Azure subscriptions / linked accounts
router.get('/linked-accounts', async (req: Request, res: Response) => {
  try {
    const targetMonth = (req.query.month && String(req.query.month).match(/^\d{4}-\d{2}$/))
      ? String(req.query.month).trim()
      : '';

    let prevMonthStr = '';
    if (targetMonth) {
      const [yearStr, monthStr] = targetMonth.split('-');
      const year = parseInt(yearStr, 10);
      const month = parseInt(monthStr, 10);
      const prevDate = new Date(Date.UTC(year, month - 2, 1));
      prevMonthStr = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;
    }

    let records: Array<{ month: string; subscription: string; cost: number }> = [];
    let budgets: Array<{
      subscriptionId: string;
      subscriptionName?: string | null;
      status: string;
      amount?: any;
      endDate?: Date | null;
    }> = [];

    const latestRun = await getLatestAzureReportRun();
    if (latestRun && isDbConfigured()) {
      try {
        const subRecords = await db.query<{ month: string; subscription: string; cost: number }>(
          `SELECT month, subscription, cost
           FROM azure_report_by_subscription
           WHERE report_run_id = $1
           ORDER BY cost DESC`,
          [latestRun.id]
        );
        records = subRecords.map((r) => ({ month: r.month, subscription: r.subscription, cost: Number(r.cost) }));
        budgets = await getAllSubscriptionBudgets();
      } catch (dbErr) {
        console.warn('Fallback from DB in Azure /linked-accounts:', dbErr);
      }
    }

    // Fallback if no DB records found
    if (records.length === 0) {
      const csvPath = path.resolve(__dirname, '../../../AzureUsageReports/latest/azure_usage_by_subscription.csv');
      if (fs.existsSync(csvPath)) {
        const content = fs.readFileSync(csvPath, 'utf8');
        const lines = content.trim().split('\n').slice(1);
        for (const line of lines) {
          const [m, s, c] = line.split(',');
          if (m && s && c) {
            records.push({ month: m.trim(), subscription: s.trim(), cost: parseFloat(c.trim()) || 0 });
          }
        }
      } else {
        records = [
          { month: '2026-08', subscription: 'Azure Primary – Migration', cost: 241255.81 },
          { month: '2026-07', subscription: 'Azure Primary – Migration', cost: 375826.95 },
        ];
      }
    }

    const availableMonths = [...new Set(records.map((r) => r.month))].sort();
    const effectiveMonth = targetMonth || availableMonths[availableMonths.length - 1] || '2026-08';
    if (!prevMonthStr) {
      const [yearStr, monthStr] = effectiveMonth.split('-');
      const year = parseInt(yearStr, 10);
      const month = parseInt(monthStr, 10);
      const prevDate = new Date(Date.UTC(year, month - 2, 1));
      prevMonthStr = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;
    }

    // Distinct subscriptions
    const subNames = [...new Set(records.map((r) => r.subscription))];
    const budgetedSubKeys = new Set<string>();
    const budgetSubIdMap = new Map<string, string>();
    for (const b of budgets) {
      if (b.subscriptionName && b.subscriptionId && !budgetSubIdMap.has(normKey(b.subscriptionName))) {
        budgetSubIdMap.set(normKey(b.subscriptionName), b.subscriptionId);
      }
      if (isActiveBudget(b)) {
        if (b.subscriptionId) budgetedSubKeys.add(normKey(b.subscriptionId));
        if (b.subscriptionName) budgetedSubKeys.add(normKey(b.subscriptionName));
      }
    }

    const subTopDriverMax = new Map<string, { service: string; cost: number }>();
    const subRealIdMap = new Map<string, string>();
    if (isDbConfigured()) {
      try {
        const groupedDrivers = await db.query<{
          subscriptionId: string;
          subscriptionName: string | null;
          service: string;
          effectiveCost: number;
        }>(
          `SELECT
             u.subscription_id AS "subscriptionId",
             u.subscription_name AS "subscriptionName",
             u.service AS "service",
             SUM(u.effective_cost) AS "effectiveCost"
           FROM azure_usage_records u
           LEFT JOIN azure_ingestion_runs r ON r.id = u.ingestion_run_id
           WHERE u.usage_month = $1
             AND ${ACTIVE_USAGE_SQL}
           GROUP BY u.subscription_id, u.subscription_name, u.service`,
          [effectiveMonth]
        );

        for (const g of groupedDrivers) {
          const svcCost = Number(g.effectiveCost || 0);
          const realId = g.subscriptionId && g.subscriptionId !== 'unknown' ? g.subscriptionId : '';
          const nameKey = normKey(g.subscriptionName);
          const idKey = normKey(realId);

          if (realId && nameKey && !subRealIdMap.has(nameKey)) {
            subRealIdMap.set(nameKey, realId);
          }

          for (const key of [nameKey, idKey]) {
            if (!key) continue;
            const prevBest = subTopDriverMax.get(key);
            if (!prevBest || svcCost > prevBest.cost) {
              subTopDriverMax.set(key, { service: g.service || 'Azure Services', cost: svcCost });
            }
          }
        }
      } catch (driverErr) {
        console.warn('Fallback top cost driver lookup in Azure /linked-accounts:', driverErr);
      }
    }

    // Include any registered active budgeted subscriptions not already represented in usage records
    const existingSubKeys = new Set<string>();
    for (const n of subNames) {
      const k = normKey(n);
      if (k) existingSubKeys.add(k);
      const mappedId = subRealIdMap.get(k);
      if (mappedId) existingSubKeys.add(normKey(mappedId));
    }
    for (const b of budgets) {
      if (!isActiveBudget(b)) continue;
      const nameKey = normKey(b.subscriptionName);
      const idKey = normKey(b.subscriptionId);
      if ((nameKey && existingSubKeys.has(nameKey)) || (idKey && existingSubKeys.has(idKey))) {
        continue;
      }
      const bName = b.subscriptionName || b.subscriptionId;
      if (bName) {
        subNames.push(bName);
        if (nameKey) existingSubKeys.add(nameKey);
        if (idKey) existingSubKeys.add(idKey);
      }
    }

    const rawAccounts = subNames.map((name, idx) => {
      const currRec = records.find((r) => r.subscription === name && r.month === effectiveMonth);
      const prevRec = records.find((r) => r.subscription === name && r.month === prevMonthStr);
      const currentSpend = currRec ? currRec.cost : 0;
      const previousSpend = prevRec ? prevRec.cost : 0;
      const diff = currentSpend - previousSpend;
      const momChangePercent = previousSpend > 0 ? Number(((diff / previousSpend) * 100).toFixed(1)) : 0;

      const key = normKey(name);
      const hasBudget = budgetedSubKeys.has(key);
      const budgetStatus: 'Budgeted' | 'Unbudgeted' = hasBudget ? 'Budgeted' : 'Unbudgeted';
      const subId =
        subRealIdMap.get(key) ||
        budgetSubIdMap.get(key) ||
        (name.startsWith('/subscriptions/') ? name : `sub-${idx + 1}`);
      const topCostDriver =
        subTopDriverMax.get(key)?.service ||
        subTopDriverMax.get(normKey(subId))?.service ||
        (currentSpend > 0 ? 'Azure Services' : 'None recorded');

      return {
        linkedAccountId: subId,
        accountName: name,
        status: 'ACTIVE',
        selectedMonth: effectiveMonth,
        currentSpend: Number(currentSpend.toFixed(2)),
        previousSpend: Number(previousSpend.toFixed(2)),
        momChangePercent,
        hasBudget,
        budgetStatus,
        topCostDriver,
      };
    });

    // Merge split rows that belong to the same real /subscriptions/<guid> (e.g. null SubAccountName in one month vs named in another)
    const mergedById = new Map<string, typeof rawAccounts[number]>();
    for (const acc of rawAccounts) {
      const mergeKey = acc.linkedAccountId.startsWith('/subscriptions/')
        ? normKey(acc.linkedAccountId)
        : `name:${normKey(acc.accountName)}`;
      const existing = mergedById.get(mergeKey);
      if (!existing) {
        mergedById.set(mergeKey, acc);
      } else {
        existing.currentSpend = Number((existing.currentSpend + acc.currentSpend).toFixed(2));
        existing.previousSpend = Number((existing.previousSpend + acc.previousSpend).toFixed(2));
        const diff = existing.currentSpend - existing.previousSpend;
        existing.momChangePercent =
          existing.previousSpend > 0 ? Number(((diff / existing.previousSpend) * 100).toFixed(1)) : 0;
        if (existing.accountName.startsWith('/subscriptions/') && !acc.accountName.startsWith('/subscriptions/')) {
          existing.accountName = acc.accountName;
        }
        if (acc.hasBudget) {
          existing.hasBudget = true;
          existing.budgetStatus = 'Budgeted';
        }
        if (existing.topCostDriver === 'None recorded' && acc.topCostDriver !== 'None recorded') {
          existing.topCostDriver = acc.topCostDriver;
        }
      }
    }

    const accounts = Array.from(mergedById.values());
    accounts.sort((a, b) => b.currentSpend - a.currentSpend);

    return res.json({
      rootAccount: {
        id: 'azure-root',
        name: 'CloudZero Limited',
        azureBillingAccountId: '46422962',
      },
      selectedMonth: effectiveMonth,
      totalLinkedAccounts: accounts.length,
      activeAccountsCount: accounts.length,
      suspendedAccountsCount: 0,
      budgetedCount: accounts.filter((a) => a.hasBudget).length,
      unbudgetedCount: accounts.filter((a) => !a.hasBudget).length,
      totalSpend: Number(accounts.reduce((sum, a) => sum + a.currentSpend, 0).toFixed(2)),
      accounts,
    });
  } catch (err: any) {
    console.error('Error in Azure /linked-accounts:', err);
    res.status(500).json({ error: 'SERVER_ERROR', message: err.message });
  }
});

// 10. Get 360-degree deep dive details for a single Azure subscription
router.get('/linked-accounts/:linkedAccountId', async (req: Request, res: Response) => {
  try {
    const { linkedAccountId } = req.params;
    const targetMonth = (req.query.month && String(req.query.month).match(/^\d{4}-\d{2}$/))
      ? String(req.query.month).trim()
      : '';
    const queryName = req.query.name ? String(req.query.name).trim() : '';

    let records: Array<{ month: string; subscription: string; cost: number }> = [];
    let budgets: Array<{
      subscriptionId: string;
      subscriptionName?: string | null;
      status: string;
      amount?: any;
      endDate?: Date | null;
    }> = [];
    const latestRun = await getLatestAzureReportRun();
    if (latestRun && isDbConfigured()) {
      try {
        const subRecords = await db.query<{ month: string; subscription: string; cost: number }>(
          `SELECT month, subscription, cost
           FROM azure_report_by_subscription
           WHERE report_run_id = $1
           ORDER BY month ASC`,
          [latestRun.id]
        );
        records = subRecords.map((r) => ({ month: r.month, subscription: r.subscription, cost: Number(r.cost) }));
        budgets = await getAllSubscriptionBudgets();
      } catch (dbErr) {
        console.warn('Fallback from DB in detail route:', dbErr);
      }
    }

    if (records.length === 0) {
      const csvPath = path.resolve(__dirname, '../../../AzureUsageReports/latest/azure_usage_by_subscription.csv');
      if (fs.existsSync(csvPath)) {
        const content = fs.readFileSync(csvPath, 'utf8');
        const lines = content.trim().split('\n').slice(1);
        for (const line of lines) {
          const [m, s, c] = line.split(',');
          if (m && s && c) {
            records.push({ month: m.trim(), subscription: s.trim(), cost: parseFloat(c.trim()) || 0 });
          }
        }
      }
    }

    const availableMonths = [...new Set(records.map((r) => r.month))].sort();
    const effectiveMonth = targetMonth || availableMonths[availableMonths.length - 1] || '2026-08';

    let prevMonthStr = '';
    const [yearStr, monthStr] = effectiveMonth.split('-');
    const year = parseInt(yearStr, 10);
    const month = parseInt(monthStr, 10);
    const prevDate = new Date(Date.UTC(year, month - 2, 1));
    prevMonthStr = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;

    // Distinct subscription names available
    const subNames = [...new Set(records.map((r) => r.subscription))];

    // Multi-tier Subscription Resolution: ID, Name, or synthetic slug (sub-1, sub-2)
    let resolvedName = queryName;
    let resolvedId = linkedAccountId;

    // 1. Match from budgets list (prefer active BUDGETED row if multiple exist)
    const matchesBudgetSub = (b: typeof budgets[number]) =>
      b.subscriptionId.toLowerCase() === linkedAccountId.toLowerCase() ||
      b.subscriptionName?.toLowerCase() === linkedAccountId.toLowerCase() ||
      (queryName && b.subscriptionName?.toLowerCase() === queryName.toLowerCase());
    const matchedBudget =
      budgets.find((b) => isActiveBudget(b) && matchesBudgetSub(b)) ||
      budgets.find(matchesBudgetSub);
    if (matchedBudget) {
      if (!resolvedName && matchedBudget.subscriptionName) resolvedName = matchedBudget.subscriptionName;
      if (matchedBudget.subscriptionId) resolvedId = matchedBudget.subscriptionId;
    }

    // 2. Match synthetic index slug (sub-1, sub-2)
    const slugMatch = linkedAccountId.match(/^sub-(\d+)$/i);
    if (slugMatch) {
      const subIndex = parseInt(slugMatch[1], 10) - 1;
      if (subNames[subIndex]) {
        resolvedName = resolvedName || subNames[subIndex];
      }
    }

    // 3. Match from records
    const subRecord = records.find((r) =>
      r.subscription.toLowerCase() === linkedAccountId.toLowerCase() ||
      (resolvedName && r.subscription.toLowerCase() === resolvedName.toLowerCase())
    );
    if (subRecord) {
      resolvedName = subRecord.subscription;
    }

    // Final resolution: never force a hardcoded default migration subscription
    const accountName = resolvedName || decodeURIComponent(linkedAccountId);
    const cleanSubId = resolvedId || linkedAccountId;

    // Historical spend strictly filtered by resolved subscription
    const historicalMonthlySpend = records
      .filter((r) => r.subscription.toLowerCase() === accountName.toLowerCase())
      .slice(-6)
      .map((r) => ({
        month: r.month,
        cost: Number(r.cost.toFixed(2)),
      }));

    const currRec = records.find((r) => r.subscription.toLowerCase() === accountName.toLowerCase() && r.month === effectiveMonth);
    const prevRec = records.find((r) => r.subscription.toLowerCase() === accountName.toLowerCase() && r.month === prevMonthStr);
    const currentSpend = currRec ? currRec.cost : 0;
    const previousSpend = prevRec ? prevRec.cost : 0;
    const diff = currentSpend - previousSpend;
    const momChangePercent = previousSpend > 0 ? Number(((diff / previousSpend) * 100).toFixed(1)) : 0;

    // Variance calculation
    const costs = historicalMonthlySpend.map((h) => h.cost);
    const mean = costs.length > 0 ? costs.reduce((a, b) => a + b, 0) / costs.length : currentSpend;
    const variance = costs.length > 0 ? costs.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / costs.length : 0;
    const stdDev = Math.sqrt(variance);

    // Multi-tier Resolution for Live Azure Services and Regions
    let services: Array<{
      service: string;
      cost: number;
      previousCost?: number;
      momChangePercent?: number;
      sharePct: number;
    }> = [];
    let regions: Array<{ region: string; cost: number; sharePct: number }> = [];
    let resourceGroups: Array<{ resourceGroup: string; cost: number; sharePct: number }> = [];

    // Tier 1: Query SQL database (pg)
    if (isDbConfigured()) {
      try {
        // 1a & 1b. Current services, previous-month services, and regions from azure_usage_records
        const [dbServices, dbPrevServices, dbRegions] = await Promise.all([
          db.query<{ service: string; effectiveCost: number }>(
            `SELECT u.service AS "service", SUM(u.effective_cost) AS "effectiveCost"
             FROM azure_usage_records u
             LEFT JOIN azure_ingestion_runs r ON r.id = u.ingestion_run_id
             WHERE u.usage_month = $1
               AND (u.subscription_id = $2 OR u.subscription_name = $3)
               AND ${ACTIVE_USAGE_SQL}
             GROUP BY u.service`,
            [effectiveMonth, cleanSubId, accountName]
          ),
          db.query<{ service: string; effectiveCost: number }>(
            `SELECT u.service AS "service", SUM(u.effective_cost) AS "effectiveCost"
             FROM azure_usage_records u
             LEFT JOIN azure_ingestion_runs r ON r.id = u.ingestion_run_id
             WHERE u.usage_month = $1
               AND (u.subscription_id = $2 OR u.subscription_name = $3)
               AND ${ACTIVE_USAGE_SQL}
             GROUP BY u.service`,
            [prevMonthStr, cleanSubId, accountName]
          ),
          db.query<{ region: string | null; effectiveCost: number }>(
            `SELECT u.region AS "region", SUM(u.effective_cost) AS "effectiveCost"
             FROM azure_usage_records u
             LEFT JOIN azure_ingestion_runs r ON r.id = u.ingestion_run_id
             WHERE u.usage_month = $1
               AND (u.subscription_id = $2 OR u.subscription_name = $3)
               AND ${ACTIVE_USAGE_SQL}
             GROUP BY u.region`,
            [effectiveMonth, cleanSubId, accountName]
          ),
        ]);

        const prevServiceCostMap = new Map<string, number>();
        for (const ps of dbPrevServices) {
          prevServiceCostMap.set(
            ps.service || 'Azure Services',
            Number(Number(ps.effectiveCost || 0).toFixed(2))
          );
        }

        if (dbServices.length > 0) {
          const totalSvc = dbServices.reduce((sum, s) => sum + Number(s.effectiveCost || 0), 0) || 1;
          services = dbServices
            .map((s) => {
              const serviceName = s.service || 'Azure Services';
              const cost = Number(Number(s.effectiveCost || 0).toFixed(2));
              const previousCost = prevServiceCostMap.get(serviceName) ?? 0;
              const svcMom =
                previousCost > 0
                  ? Number((((cost - previousCost) / previousCost) * 100).toFixed(1))
                  : 0;
              return {
                service: serviceName,
                cost,
                previousCost,
                momChangePercent: svcMom,
                sharePct: Math.round((cost / totalSvc) * 100),
              };
            })
            .filter((s) => s.cost > 0)
            .sort((a, b) => b.cost - a.cost);
        }

        if (dbRegions.length > 0) {
          const totalRgn = dbRegions.reduce((sum, r) => sum + Number(r.effectiveCost || 0), 0) || 1;
          regions = dbRegions
            .map((r) => {
              const cost = Number(Number(r.effectiveCost || 0).toFixed(2));
              return {
                region: r.region || 'global',
                cost,
                sharePct: Math.round((cost / totalRgn) * 100),
              };
            })
            .filter((r) => r.cost > 0)
            .sort((a, b) => b.cost - a.cost);
        }

        // 1c. Resource Groups from pre-aggregated azure_report_by_resource_group
        if (latestRun) {
          const dbRGs = await db.query<{ resourceGroup: string; cost: number }>(
            `SELECT resource_group AS "resourceGroup", cost
             FROM azure_report_by_resource_group
             WHERE report_run_id = $1
               AND month = $2
               AND subscription = $3
             ORDER BY cost DESC`,
            [latestRun.id, effectiveMonth, accountName]
          );

          if (dbRGs.length > 0) {
            const totalRg = dbRGs.reduce((sum, rg) => sum + Number(rg.cost || 0), 0) || 1;
            resourceGroups = dbRGs
              .map((rg) => {
                const cost = Number(Number(rg.cost || 0).toFixed(2));
                return {
                  resourceGroup: rg.resourceGroup,
                  cost,
                  sharePct: Math.round((cost / totalRg) * 100),
                };
              })
              .filter((rg) => rg.cost > 0);
          }
        }
      } catch (dbErr) {
        console.warn('DB query fallback for services/regions:', dbErr);
      }
    }

    // Tier 2: Try reading detailed services/regions from usage-details.json (scoped strictly to this subscription)
    if (services.length === 0 && regions.length === 0) {
      try {
        const usagePath = path.resolve(__dirname, '../../../data/azure/usage-details.json');
        if (fs.existsSync(usagePath)) {
          const rawJson = fs.readFileSync(usagePath, 'utf8');
          const usageData = JSON.parse(rawJson);
          const normAccountName = accountName.replace(/[\u2010-\u2015]/g, '-').toLowerCase().trim();
          const normCleanId = cleanSubId.replace(/[\u2010-\u2015]/g, '-').toLowerCase().trim();

          const monthUsage = usageData.filter((u: any) => {
            const isMonth = (u.date || u.billingPeriodStartDate || '').startsWith(effectiveMonth);
            const uSubId = (u.subscriptionId || u.SubscriptionId || '').toLowerCase().trim();
            const uSubName = (u.subscriptionName || u.SubscriptionName || '').replace(/[\u2010-\u2015]/g, '-').toLowerCase().trim();
            const subMatch = (
              (uSubId && (uSubId === normCleanId || uSubId === normAccountName)) ||
              (uSubName && (uSubName === normAccountName || uSubName === normCleanId))
            );
            return isMonth && subMatch;
          });

          if (monthUsage.length > 0) {
            const svcMap = new Map<string, number>();
            const rgnMap = new Map<string, number>();
            for (const item of monthUsage) {
              const sName = item.consumedService || 'Azure Services';
              const rName = item.resourceLocation || 'global';
              const cost = Number(item.cost || 0);
              svcMap.set(sName, (svcMap.get(sName) || 0) + cost);
              rgnMap.set(rName, (rgnMap.get(rName) || 0) + cost);
            }
            const totalSvc = Array.from(svcMap.values()).reduce((a, b) => a + b, 0) || 1;
            services = Array.from(svcMap.entries())
              .map(([service, cost]) => ({
                service,
                cost: Number(cost.toFixed(2)),
                sharePct: Math.round((cost / totalSvc) * 100),
              }))
              .filter((s) => s.cost > 0)
              .sort((a, b) => b.cost - a.cost);

            const totalRgn = Array.from(rgnMap.values()).reduce((a, b) => a + b, 0) || 1;
            regions = Array.from(rgnMap.entries())
              .map(([region, cost]) => ({
                region,
                cost: Number(cost.toFixed(2)),
                sharePct: Math.round((cost / totalRgn) * 100),
              }))
              .filter((r) => r.cost > 0)
              .sort((a, b) => b.cost - a.cost);
          }
        }
      } catch (e) {
        // Fallback to CSV
      }
    }

    // Tier 3: CSV fallback reports if this subscription is the primary or matches
    if (regions.length === 0 && (subNames.length <= 1 || accountName.toLowerCase().includes('migration'))) {
      const rgnCsvPath = path.resolve(__dirname, '../../../AzureUsageReports/latest/azure_usage_by_region.csv');
      if (fs.existsSync(rgnCsvPath)) {
        const content = fs.readFileSync(rgnCsvPath, 'utf8');
        const lines = content.trim().split('\n').slice(1);
        const rgnMap = new Map<string, number>();
        for (const line of lines) {
          const [m, r, c] = line.split(',');
          if (m && r && c && m.trim() === effectiveMonth) {
            const cost = parseFloat(c.trim()) || 0;
            if (cost > 0) {
              rgnMap.set(r.trim(), cost);
            }
          }
        }
        if (rgnMap.size > 0) {
          const totalRgn = Array.from(rgnMap.values()).reduce((a, b) => a + b, 0) || 1;
          regions = Array.from(rgnMap.entries())
            .map(([region, cost]) => ({
              region,
              cost: Number(cost.toFixed(2)),
              sharePct: Math.round((cost / totalRgn) * 100),
            }))
            .sort((a, b) => b.cost - a.cost);
        }
      }
    }

    if (services.length === 0 && (subNames.length <= 1 || accountName.toLowerCase().includes('migration'))) {
      const svcCsvPath = path.resolve(__dirname, '../../../AzureUsageReports/latest/azure_usage_by_service.csv');
      if (fs.existsSync(svcCsvPath)) {
        const content = fs.readFileSync(svcCsvPath, 'utf8');
        const lines = content.trim().split('\n').slice(1);
        const svcMap = new Map<string, number>();
        for (const line of lines) {
          const [m, s, c] = line.split(',');
          if (m && s && c && m.trim() === effectiveMonth) {
            const cost = parseFloat(c.trim()) || 0;
            if (cost > 0) {
              svcMap.set(s.trim(), cost);
            }
          }
        }
        if (svcMap.size > 0) {
          const totalSvc = Array.from(svcMap.values()).reduce((a, b) => a + b, 0) || 1;
          services = Array.from(svcMap.entries())
            .map(([service, cost]) => ({
              service,
              cost: Number(cost.toFixed(2)),
              sharePct: Math.round((cost / totalSvc) * 100),
            }))
            .sort((a, b) => b.cost - a.cost);
        }
      }
    }

    const hasBudget = matchedBudget ? matchedBudget.status === 'BUDGETED' : false;
    const budgetStatus: 'Budgeted' | 'Unbudgeted' = hasBudget ? 'Budgeted' : 'Unbudgeted';
    const topCostDriver = services[0]?.service || (currentSpend > 0 ? 'Cloud Infrastructure' : 'None recorded');

    return res.json({
      account: {
        linkedAccountId: cleanSubId,
        accountName,
        status: 'ACTIVE',
        rootAccount: {
          id: 'azure-root',
          name: 'CloudZero Limited',
          azureBillingAccountId: '46422962',
        },
      },
      selectedMonth: effectiveMonth,
      financials: {
        currentMonth: effectiveMonth,
        currentSpend: Number(currentSpend.toFixed(2)),
        previousSpend: Number(previousSpend.toFixed(2)),
        momChangePercent,
        historicalMonthlySpend,
      },
      variance: {
        mean: Number(mean.toFixed(2)),
        stdDev: Number(stdDev.toFixed(2)),
        min: costs.length > 0 ? Math.min(...costs) : currentSpend,
        max: costs.length > 0 ? Math.max(...costs) : currentSpend,
        latestVsMeanPct: mean > 0 ? Number((((currentSpend - mean) / mean) * 100).toFixed(1)) : 0,
        volatilityCategory: stdDev / (mean || 1) > 0.5 ? 'Volatile' : 'Moderate',
      },
      governance: {
        hasBudget,
        status: budgetStatus,
        topCostDriver,
      },
      liveAzure: {
        available: services.length > 0 || regions.length > 0,
        services,
        regions,
        resourceGroups,
      },
    });
  } catch (err: any) {
    console.error('Error in Azure /linked-accounts/:linkedAccountId:', err);
    res.status(500).json({ error: 'SERVER_ERROR', message: err.message });
  }
});

export default router;
