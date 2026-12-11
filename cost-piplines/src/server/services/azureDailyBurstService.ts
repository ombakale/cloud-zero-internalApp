import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, isDbConfigured } from '../db.ts';
import { ensureAlertTablesExist } from '../db-alert-tables.ts';
import {
  type EmailDeliveryResult,
  type StoredAccountBudget,
  deliverHtmlEmail,
  listRawBudgets,
  normalizeEmailList,
} from './accountBudgetService.ts';
import { convertAzureInrToUsd } from '../../utils/azureCurrency.ts';
import {
  AZURE_FALLBACK_ROUTING_BANNER_HTML,
  AZURE_FALLBACK_ROUTING_BANNER_TEXT,
  getAzureSubscriptionOwnerDirectory,
  resolveAzureAlertRecipients,
  resolveAzureFallbackEmails,
  resolveGlobalAlertCcEmails,
  type AzureBudgetContactRow,
  type AzureSubscriptionOwnerEntry,
} from './accountOwnershipService.ts';
import {
  type AlertDeliveryMode,
  getAlertDeliveryMode,
  isAlertReviewMode,
  stageAlertForReview,
} from './alertReviewService.ts';
import { recordEmailAudit } from '../../logging/auditLogger.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BURST_LOG_DIR = path.resolve(__dirname, '../../alerts/logs');

export interface ServiceUsageRow {
  subscriptionId: string;
  subscriptionName: string;
  service: string;
  cost: number;
  billingCurrency: string;
}

export interface BurstServiceDriver {
  service: string;
  prevMonthDailyAvg: number;
  currentDayCost: number;
  deltaOverDailyAvg: number;
  multipleOfDailyAvg: number | null;
}

export interface AzureDailyBurst {
  evaluationDate: string;
  previousMonth: string;
  daysInPreviousMonth: number;
  subscriptionId: string;
  subscriptionName: string;
  billingCurrency: 'INR' | 'USD';
  previousMonthCost: number;
  previousMonthDailyAvg: number;
  currentDayCost: number;
  percentOfPrevMonth: number;
  thresholdPercent: number;
  thresholdAmount: number;
  minCostFloorApplied: number;
  topDrivers: BurstServiceDriver[];
}

export interface BurstDetectionOptions {
  evaluationDate: string;
  previousMonth: string;
  daysInPreviousMonth?: number;
  thresholdPercent?: number;
  minCostFloorInr?: number;
  minCostFloorUsd?: number;
  minCostFloorOverride?: number;
}

export interface BurstRecipientResolution {
  recipients: string[];
  contactName: string | null;
  usedFallback: boolean;
  source?: string;
  sourcesUsed?: string[];
}

export interface BurstNotificationResult {
  burst: AzureDailyBurst;
  recipients: string[];
  usedFallback: boolean;
  skippedReason?: 'ALREADY_SENT' | 'NO_RECIPIENTS';
  emailResult?: EmailDeliveryResult;
}

export interface BurstEvaluationSummary {
  deliveryMode: AlertDeliveryMode;
  evaluationDate: string;
  previousMonth: string;
  subscriptionsEvaluated: number;
  burstsDetected: number;
  emailsSent: number;
  stagedCount: number;
  skippedAlreadySent: number;
  skippedNoRecipients: number;
  failedCount: number;
  results: BurstNotificationResult[];
}

export function parseNonNegativeNumber(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

export const DEFAULT_BURST_CONFIG = {
  thresholdPercent: parseNonNegativeNumber(process.env.AZURE_BURST_THRESHOLD_PERCENT, 10),
  minCostFloorInr: parseNonNegativeNumber(
    process.env.AZURE_BURST_MIN_COST_INR ?? process.env.AZURE_BURST_MIN_DELTA_INR,
    500
  ),
  minCostFloorUsd: parseNonNegativeNumber(
    process.env.AZURE_BURST_MIN_COST_USD ?? process.env.AZURE_BURST_MIN_DELTA_USD,
    10
  ),
  dataLagDays: parseNonNegativeNumber(process.env.AZURE_BURST_DATA_LAG_DAYS, 1),
};

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function cleanSubscriptionId(raw: string): string {
  return String(raw || '')
    .replace(/^\/?subscriptions\//i, '')
    .trim()
    .toLowerCase();
}

function normalizeName(raw: string): string {
  return String(raw || '')
    .replace(/[\u2010-\u2015]/g, '-')
    .trim()
    .toLowerCase();
}

export function getDateDaysBefore(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid date "${dateStr}". Expected YYYY-MM-DD.`);
  }
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

export function getPreviousMonthInfo(dateStr: string): {
  previousMonth: string;
  daysInPreviousMonth: number;
} {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new Error(`Invalid date "${dateStr}". Expected YYYY-MM-DD.`);
  }
  const [y, m] = dateStr.split('-').map((v) => parseInt(v, 10));
  const prevStart = new Date(Date.UTC(y, m - 2, 1));
  const prevEnd = new Date(Date.UTC(y, m - 1, 0));
  const previousMonth = `${prevStart.getUTCFullYear()}-${String(prevStart.getUTCMonth() + 1).padStart(2, '0')}`;
  return {
    previousMonth,
    daysInPreviousMonth: prevEnd.getUTCDate(),
  };
}

export function todayUTC(): string {
  return new Date().toISOString().slice(0, 10);
}

function resolveCurrency(raw?: string | null): 'INR' | 'USD' {
  return String(raw || '').trim().toUpperCase() === 'USD' ? 'USD' : 'INR';
}

function formatCurrency(amount: number, currency: 'INR' | 'USD'): string {
  const locale = currency === 'INR' ? 'en-IN' : 'en-US';
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(amount) ? amount : 0);
}

function escapeHtml(val: unknown): string {
  return String(val ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

// ── Pure Detection Logic (Single Day >= X% of Previous Month's Total) ───────

export function detectDailyBursts(
  dayRows: ServiceUsageRow[],
  prevMonthRows: ServiceUsageRow[],
  options: BurstDetectionOptions
): { subscriptionsEvaluated: number; bursts: AzureDailyBurst[] } {
  const thresholdPercent = options.thresholdPercent ?? DEFAULT_BURST_CONFIG.thresholdPercent;
  const minCostFloorInr = options.minCostFloorInr ?? DEFAULT_BURST_CONFIG.minCostFloorInr;
  const minCostFloorUsd = options.minCostFloorUsd ?? DEFAULT_BURST_CONFIG.minCostFloorUsd;
  const daysInPreviousMonth =
    options.daysInPreviousMonth ?? getPreviousMonthInfo(options.evaluationDate).daysInPreviousMonth;

  type SubBucket = {
    subscriptionId: string;
    subscriptionName: string;
    billingCurrency: 'INR' | 'USD';
    prevMonthTotal: number;
    currDayTotal: number;
    services: Map<string, { prevMonth: number; currDay: number }>;
  };

  const subs = new Map<string, SubBucket>();

  const getOrCreate = (row: ServiceUsageRow): SubBucket | null => {
    const key = cleanSubscriptionId(row.subscriptionId);
    if (!key) return null;
    let bucket = subs.get(key);
    if (!bucket) {
      bucket = {
        subscriptionId: row.subscriptionId.trim(),
        subscriptionName: (row.subscriptionName || row.subscriptionId).trim(),
        billingCurrency: resolveCurrency(row.billingCurrency),
        prevMonthTotal: 0,
        currDayTotal: 0,
        services: new Map(),
      };
      subs.set(key, bucket);
    } else if (bucket.subscriptionName === bucket.subscriptionId && row.subscriptionName) {
      bucket.subscriptionName = row.subscriptionName.trim();
    }
    return bucket;
  };

  for (const row of prevMonthRows) {
    const bucket = getOrCreate(row);
    if (!bucket) continue;
    const cost = Number(row.cost) || 0;
    const svcName = (row.service || 'Unknown Azure Service').trim();
    const svc = bucket.services.get(svcName) || { prevMonth: 0, currDay: 0 };
    bucket.prevMonthTotal += cost;
    svc.prevMonth += cost;
    bucket.services.set(svcName, svc);
  }

  for (const row of dayRows) {
    const bucket = getOrCreate(row);
    if (!bucket) continue;
    const cost = Number(row.cost) || 0;
    const svcName = (row.service || 'Unknown Azure Service').trim();
    const svc = bucket.services.get(svcName) || { prevMonth: 0, currDay: 0 };
    bucket.currDayTotal += cost;
    svc.currDay += cost;
    bucket.services.set(svcName, svc);
  }

  const bursts: AzureDailyBurst[] = [];

  for (const bucket of subs.values()) {
    const previousMonthCost = round2(bucket.prevMonthTotal);
    const currentDayCost = round2(bucket.currDayTotal);

    if (previousMonthCost <= 0 || currentDayCost <= 0) continue;

    const percentOfPrevMonth = round2((currentDayCost / previousMonthCost) * 100);
    const thresholdAmount = round2((previousMonthCost * thresholdPercent) / 100);
    const minCostFloorApplied =
      options.minCostFloorOverride !== undefined
        ? options.minCostFloorOverride
        : bucket.billingCurrency === 'USD'
        ? minCostFloorUsd
        : minCostFloorInr;

    if (percentOfPrevMonth < thresholdPercent || currentDayCost < minCostFloorApplied) {
      continue;
    }

    const previousMonthDailyAvg = round2(previousMonthCost / Math.max(1, daysInPreviousMonth));

    const topDrivers: BurstServiceDriver[] = Array.from(bucket.services.entries())
      .map(([service, vals]) => {
        const prevAvg = round2(vals.prevMonth / Math.max(1, daysInPreviousMonth));
        const curr = round2(vals.currDay);
        const delta = round2(curr - prevAvg);
        return {
          service,
          prevMonthDailyAvg: prevAvg,
          currentDayCost: curr,
          deltaOverDailyAvg: delta,
          multipleOfDailyAvg: prevAvg > 0 ? round2(curr / prevAvg) : null,
        };
      })
      .filter((d) => d.currentDayCost > 0 && d.deltaOverDailyAvg > 0)
      .sort((a, b) => b.deltaOverDailyAvg - a.deltaOverDailyAvg)
      .slice(0, 5);

    bursts.push({
      evaluationDate: options.evaluationDate,
      previousMonth: options.previousMonth,
      daysInPreviousMonth,
      subscriptionId: bucket.subscriptionId,
      subscriptionName: bucket.subscriptionName,
      billingCurrency: bucket.billingCurrency,
      previousMonthCost,
      previousMonthDailyAvg,
      currentDayCost,
      percentOfPrevMonth,
      thresholdPercent,
      thresholdAmount,
      minCostFloorApplied,
      topDrivers,
    });
  }

  bursts.sort(
    (a, b) =>
      convertAzureInrToUsd(b.currentDayCost, b.billingCurrency) -
      convertAzureInrToUsd(a.currentDayCost, a.billingCurrency)
  );
  return { subscriptionsEvaluated: subs.size, bursts };
}

// ── Recipient Resolution ────────────────────────────────────────────────────

export function resolveBurstRecipients(
  subscriptionId: string,
  subscriptionName: string,
  azureBudgets: StoredAccountBudget[],
  fallbackEmails: string[],
  extra?: {
    syncedAzureBudgets?: AzureBudgetContactRow[];
    ownerDirectory?: Map<string, AzureSubscriptionOwnerEntry>;
    rbacExcludeEmails?: string | string[] | null;
  }
): BurstRecipientResolution {
  const manualAzure = azureBudgets.filter((b) => b.cloudProvider === 'azure' && b.isActive);
  const res = resolveAzureAlertRecipients({
    subscriptionId,
    subscriptionName,
    manualAzureBudgets: manualAzure,
    syncedAzureBudgets: extra?.syncedAzureBudgets,
    ownerDirectory: extra?.ownerDirectory,
    fallbackEmails,
    rbacExcludeEmails: extra?.rbacExcludeEmails,
  });

  return {
    recipients: res.recipients,
    contactName: res.contactName,
    usedFallback: res.usedFallback,
    source: res.source,
    sourcesUsed: res.sourcesUsed,
  };
}

// ── Email Content Builder ───────────────────────────────────────────────────

export function buildDailyBurstEmailContent(
  burst: AzureDailyBurst,
  recipientInfo: BurstRecipientResolution
): { subject: string; html: string; text: string } {
  const cur = 'USD' as const;
  const toUsd = (amount: number) => round2(convertAzureInrToUsd(amount, burst.billingCurrency));
  const currentDayCostUsd = toUsd(burst.currentDayCost);
  const previousMonthCostUsd = toUsd(burst.previousMonthCost);
  const previousMonthDailyAvgUsd = toUsd(burst.previousMonthDailyAvg);
  const thresholdAmountUsd = toUsd(burst.thresholdAmount);
  const minCostFloorUsd = toUsd(burst.minCostFloorApplied);

  const pctStr = `${burst.percentOfPrevMonth.toFixed(1)}%`;
  const currStr = formatCurrency(currentDayCostUsd, cur);
  const prevMonthStr = formatCurrency(previousMonthCostUsd, cur);
  const prevDailyAvgStr = formatCurrency(previousMonthDailyAvgUsd, cur);
  const thresholdAmtStr = formatCurrency(thresholdAmountUsd, cur);

  const subject = `[Azure Cost Burst] ${burst.subscriptionName} burned ${pctStr} of ${burst.previousMonth} spend (${currStr}) on ${burst.evaluationDate}`;

  const driverRows =
    burst.topDrivers.length > 0
      ? burst.topDrivers
          .map((d) => {
            const multStr =
              d.multipleOfDailyAvg !== null ? `${d.multipleOfDailyAvg.toFixed(1)}x avg` : 'New';
            const prevAvgUsd = toUsd(d.prevMonthDailyAvg);
            const currDayUsd = toUsd(d.currentDayCost);
            const deltaUsd = toUsd(d.deltaOverDailyAvg);
            return `
              <tr style="border-bottom:1px solid #e2e8f0;">
                <td style="padding:8px 10px;color:#0f172a;font-size:13px;">${escapeHtml(d.service)}</td>
                <td style="padding:8px 10px;color:#475569;font-size:13px;text-align:right;">${escapeHtml(formatCurrency(prevAvgUsd, cur))}/day</td>
                <td style="padding:8px 10px;color:#0f172a;font-size:13px;font-weight:600;text-align:right;">${escapeHtml(formatCurrency(currDayUsd, cur))}</td>
                <td style="padding:8px 10px;color:#dc2626;font-size:13px;font-weight:600;text-align:right;">+${escapeHtml(formatCurrency(deltaUsd, cur))} (${multStr})</td>
              </tr>`;
          })
          .join('')
      : `<tr><td colspan="4" style="padding:10px;color:#64748b;font-size:13px;">No individual service breakdown available.</td></tr>`;

  const fallbackBanner = recipientInfo.usedFallback ? AZURE_FALLBACK_ROUTING_BANNER_HTML : '';

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:20px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
  <div style="max-width:660px;margin:0 auto;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid #e2e8f0;">
    <div style="background:#0078d4;padding:20px 24px;color:#ffffff;">
      <div style="font-size:11px;letter-spacing:0.8px;text-transform:uppercase;opacity:0.9;">Azure Daily Cost Burst Alert</div>
      <h1 style="margin:6px 0 0;font-size:20px;font-weight:700;">${escapeHtml(burst.subscriptionName)}</h1>
      <div style="margin-top:4px;font-size:12px;opacity:0.9;">Subscription ID: ${escapeHtml(burst.subscriptionId)}</div>
    </div>

    <div style="padding:22px 24px;">
      ${fallbackBanner}

      <table style="width:100%;border-collapse:separate;border-spacing:10px 0;margin:0 -10px 18px;">
        <tr>
          <td style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;width:33%;">
            <div style="font-size:11px;color:#64748b;text-transform:uppercase;">Prev Month (${escapeHtml(burst.previousMonth)})</div>
            <div style="font-size:18px;font-weight:700;color:#334155;margin-top:4px;">${escapeHtml(prevMonthStr)}</div>
            <div style="font-size:11px;color:#64748b;">Avg ${escapeHtml(prevDailyAvgStr)}/day</div>
          </td>
          <td style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;width:33%;">
            <div style="font-size:11px;color:#64748b;text-transform:uppercase;">Eval Day (${escapeHtml(burst.evaluationDate)})</div>
            <div style="font-size:18px;font-weight:700;color:#0f172a;margin-top:4px;">${escapeHtml(currStr)}</div>
            <div style="font-size:11px;color:#64748b;">Limit: ${escapeHtml(thresholdAmtStr)} (${burst.thresholdPercent}%)</div>
          </td>
          <td style="background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:12px;width:33%;">
            <div style="font-size:11px;color:#b91c1c;text-transform:uppercase;">Share of Prev Month</div>
            <div style="font-size:18px;font-weight:700;color:#dc2626;margin-top:4px;">${escapeHtml(pctStr)}</div>
            <div style="font-size:11px;color:#b91c1c;">in a single day</div>
          </td>
        </tr>
      </table>

      <p style="margin:0 0 16px;font-size:13px;color:#334155;line-height:1.5;">
        ${recipientInfo.contactName ? `Hi ${escapeHtml(recipientInfo.contactName)}, ` : ''}On <strong>${escapeHtml(burst.evaluationDate)}</strong>, Azure subscription <strong>${escapeHtml(burst.subscriptionName)}</strong> spent <strong>${escapeHtml(currStr)}</strong> — which is <strong>${escapeHtml(pctStr)}</strong> of its entire <strong>${escapeHtml(burst.previousMonth)}</strong> spend (${escapeHtml(prevMonthStr)}), exceeding the alert rule (<strong>&ge; ${burst.thresholdPercent}% of previous month</strong> and <strong>&ge; ${escapeHtml(formatCurrency(minCostFloorUsd, cur))}</strong>).
      </p>

      <h2 style="margin:0 0 8px;font-size:14px;color:#0f172a;">Top Services Driving the Burst</h2>
      <table style="width:100%;border-collapse:collapse;border:1px solid #e2e8f0;border-radius:6px;overflow:hidden;">
        <thead>
          <tr style="background:#f8fafc;border-bottom:1px solid #e2e8f0;text-align:left;">
            <th style="padding:8px 10px;color:#475569;font-size:11px;text-transform:uppercase;">Service</th>
            <th style="padding:8px 10px;color:#475569;font-size:11px;text-transform:uppercase;text-align:right;">Prev Month Avg</th>
            <th style="padding:8px 10px;color:#475569;font-size:11px;text-transform:uppercase;text-align:right;">Eval Day</th>
            <th style="padding:8px 10px;color:#475569;font-size:11px;text-transform:uppercase;text-align:right;">Above Avg</th>
          </tr>
        </thead>
        <tbody>${driverRows}</tbody>
      </table>

      <p style="margin:20px 0 0;padding-top:12px;border-top:1px solid #e2e8f0;font-size:11px;color:#94a3b8;text-align:center;">
        Cloud Cost Intelligence &amp; FinOps Platform &bull; Automated Azure Daily Cost-Burst Alerting
      </p>
    </div>
  </div>
</body>
</html>`;

  const driversText = burst.topDrivers
    .map(
      (d) =>
        `  - ${d.service}: avg ${formatCurrency(toUsd(d.prevMonthDailyAvg), cur)}/day -> ${formatCurrency(toUsd(d.currentDayCost), cur)} (+${formatCurrency(toUsd(d.deltaOverDailyAvg), cur)})`
    )
    .join('\n');

  const text = [
    subject,
    `Subscription: ${burst.subscriptionName} (${burst.subscriptionId})`,
    `Previous Month (${burst.previousMonth}): ${prevMonthStr} (avg ${prevDailyAvgStr}/day)`,
    `Evaluation Day (${burst.evaluationDate}): ${currStr} (${pctStr} of ${burst.previousMonth})`,
    `Rule: >= ${burst.thresholdPercent}% of prev month (${thresholdAmtStr}) AND >= ${formatCurrency(minCostFloorUsd, cur)}`,
    recipientInfo.usedFallback ? AZURE_FALLBACK_ROUTING_BANNER_TEXT : '',
    driversText ? `Top Drivers:\n${driversText}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return { subject, html, text };
}

// ── Database Queries & Idempotency ──────────────────────────────────────────

async function resolveEvaluationDate(
  explicitDate?: string,
  lagDays = DEFAULT_BURST_CONFIG.dataLagDays
): Promise<string> {
  if (explicitDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(explicitDate)) {
      throw new Error(`Invalid --date "${explicitDate}". Expected YYYY-MM-DD.`);
    }
    return explicitDate;
  }

  const maxAllowedDate = getDateDaysBefore(todayUTC(), lagDays);
  if (!isDbConfigured()) return maxAllowedDate;

  try {
    const rows = await db.query<{ latest_date: Date | string | null }>(
      `SELECT MAX("usage_date") AS "latest_date"
       FROM "azure_usage_records"
       WHERE "is_duplicate_of_earlier_row" = FALSE
         AND "is_superseded_by_later_row" = FALSE
         AND "is_excluded_from_alerts" = FALSE
         AND (
           "ingestion_run_id" IS NULL
           OR EXISTS (
             SELECT 1
             FROM "azure_ingestion_runs" r
             WHERE r."id" = "azure_usage_records"."ingestion_run_id"
               AND r."status" = 'success'
           )
         )
         AND "usage_date" <= CAST($1 AS DATE)`,
      [maxAllowedDate]
    );
    const raw = rows[0]?.latest_date;
    if (raw) {
      return raw instanceof Date ? raw.toISOString().slice(0, 10) : String(raw).slice(0, 10);
    }
  } catch (err: any) {
    console.warn('[AzureDailyBurst] Failed resolving latest usage_date, using lag default:', err.message);
  }

  return maxAllowedDate;
}

function mapRawUsageRows(
  rows: Array<{
    subscription_id: string;
    subscription_name: string | null;
    service: string | null;
    billing_currency: string | null;
    total_cost: unknown;
  }>
): ServiceUsageRow[] {
  return rows.map((r) => ({
    subscriptionId: String(r.subscription_id || '').trim(),
    subscriptionName: String(r.subscription_name || r.subscription_id || 'Unknown').trim(),
    service: String(r.service || 'Unknown Azure Service').trim(),
    billingCurrency: String(r.billing_currency || 'INR').trim(),
    cost: Number(r.total_cost) || 0,
  }));
}

async function loadEvaluationDayUsage(
  evaluationDate: string,
  usageOnly: boolean
): Promise<ServiceUsageRow[]> {
  if (!isDbConfigured()) {
    throw new Error('Database client is not initialized (missing DATABASE_URL).');
  }

  const usageFilter = usageOnly ? `AND LOWER(COALESCE("charge_type", '')) = 'usage'` : '';
  const rows = await db.query<{
    subscription_id: string;
    subscription_name: string | null;
    service: string | null;
    billing_currency: string | null;
    total_cost: unknown;
  }>(
    `SELECT
       "subscription_id",
       MAX("subscription_name") AS "subscription_name",
       "service",
       MAX("billing_currency") AS "billing_currency",
       SUM(COALESCE("effective_cost", "billed_cost", 0)) AS "total_cost"
     FROM "azure_usage_records"
     WHERE "is_duplicate_of_earlier_row" = FALSE
       AND "is_superseded_by_later_row" = FALSE
       AND "is_excluded_from_alerts" = FALSE
       AND (
         "ingestion_run_id" IS NULL
         OR EXISTS (
           SELECT 1
           FROM "azure_ingestion_runs" r
           WHERE r."id" = "azure_usage_records"."ingestion_run_id"
             AND r."status" = 'success'
         )
       )
       AND "usage_date" = CAST($1 AS DATE)
       ${usageFilter}
     GROUP BY "subscription_id", "service"`,
    [evaluationDate]
  );

  return mapRawUsageRows(rows);
}

async function loadPreviousMonthUsage(
  previousMonth: string,
  usageOnly: boolean
): Promise<ServiceUsageRow[]> {
  if (!isDbConfigured()) {
    throw new Error('Database client is not initialized (missing DATABASE_URL).');
  }

  const usageFilter = usageOnly ? `AND LOWER(COALESCE("charge_type", '')) = 'usage'` : '';
  const rows = await db.query<{
    subscription_id: string;
    subscription_name: string | null;
    service: string | null;
    billing_currency: string | null;
    total_cost: unknown;
  }>(
    `SELECT
       "subscription_id",
       MAX("subscription_name") AS "subscription_name",
       "service",
       MAX("billing_currency") AS "billing_currency",
       SUM(COALESCE("effective_cost", "billed_cost", 0)) AS "total_cost"
     FROM "azure_usage_records"
     WHERE "is_duplicate_of_earlier_row" = FALSE
       AND "is_superseded_by_later_row" = FALSE
       AND "is_excluded_from_alerts" = FALSE
       AND (
         "ingestion_run_id" IS NULL
         OR EXISTS (
           SELECT 1
           FROM "azure_ingestion_runs" r
           WHERE r."id" = "azure_usage_records"."ingestion_run_id"
             AND r."status" = 'success'
         )
       )
       AND "usage_month" = $1
       ${usageFilter}
     GROUP BY "subscription_id", "service"`,
    [previousMonth]
  );

  return mapRawUsageRows(rows);
}

async function getAlreadySentSubscriptionIds(evaluationDate: string): Promise<Set<string>> {
  const sent = new Set<string>();
  if (!isDbConfigured()) return sent;

  try {
    await ensureAlertTablesExist(db);
    const rows = await db.query<{ subscription_id: string }>(
      `SELECT "subscription_id"
       FROM "azure_daily_burst_alerts"
       WHERE "evaluation_date" = $1
         AND "sent" = TRUE`,
      [evaluationDate]
    );
    for (const r of rows) {
      sent.add(cleanSubscriptionId(r.subscription_id));
    }
  } catch (err: any) {
    console.warn('[AzureDailyBurst] Could not query azure_daily_burst_alerts:', err.message);
  }
  return sent;
}

async function recordBurstAlertAudit(
  burst: AzureDailyBurst,
  recipients: string[],
  usedFallback: boolean,
  emailResult: EmailDeliveryResult
): Promise<void> {
  if (!isDbConfigured()) return;
  try {
    await ensureAlertTablesExist(db);
    const canonicalSubId = cleanSubscriptionId(burst.subscriptionId) || burst.subscriptionId;
    const driversJson = JSON.stringify(burst.topDrivers);
    const recipientsStr = recipients.join(', ');
    const sentBit = Boolean(emailResult.sent || emailResult.stagedForReview);
    const errMsg = emailResult.error ? emailResult.error.slice(0, 1000) : null;

    await db.execute(
      `DELETE FROM "azure_daily_burst_alerts"
       WHERE "evaluation_date" = $1
         AND (
           "subscription_id" = $2
           OR "subscription_id" = $3
         )`,
      [burst.evaluationDate, canonicalSubId, burst.subscriptionId]
    );

    await db.execute(
      `INSERT INTO "azure_daily_burst_alerts" (
         "evaluation_date",
         "previous_month",
         "subscription_id",
         "subscription_name",
         "previous_month_cost",
         "current_day_cost",
         "percent_of_prev_month",
         "billing_currency",
         "threshold_percent",
         "min_cost_floor",
         "top_drivers_json",
         "recipients",
         "used_fallback_email",
         "transport",
         "sent",
         "error_message"
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [
        burst.evaluationDate,
        burst.previousMonth,
        canonicalSubId,
        burst.subscriptionName,
        burst.previousMonthCost,
        burst.currentDayCost,
        burst.percentOfPrevMonth,
        burst.billingCurrency,
        burst.thresholdPercent,
        burst.minCostFloorApplied,
        driversJson,
        recipientsStr,
        Boolean(usedFallback),
        emailResult.transport,
        sentBit,
        errMsg,
      ]
    );
  } catch (err: any) {
    console.warn('[AzureDailyBurst] Failed recording burst alert audit row:', err.message);
  }
}

// ── End-to-End Pipeline ─────────────────────────────────────────────────────

export async function evaluateAndNotifyAzureDailyBursts(options?: {
  date?: string;
  thresholdPercent?: number;
  minCostFloorOverride?: number;
  usageOnly?: boolean;
  fallbackEmail?: string;
  ccEmail?: string;
  dryRun?: boolean;
  force?: boolean;
}): Promise<BurstEvaluationSummary> {
  const dryRun = Boolean(options?.dryRun);
  const force = Boolean(options?.force);
  const usageOnly = Boolean(options?.usageOnly);

  const evaluationDate = await resolveEvaluationDate(options?.date);
  const { previousMonth, daysInPreviousMonth } = getPreviousMonthInfo(evaluationDate);

  if (isDbConfigured()) {
    await ensureAlertTablesExist(db);
  }

  const [dayRows, prevMonthRows, azureBudgets, alreadySent, syncedAzureBudgets, ownerDirectory] = await Promise.all([
    loadEvaluationDayUsage(evaluationDate, usageOnly),
    loadPreviousMonthUsage(previousMonth, usageOnly),
    listRawBudgets('azure'),
    force ? Promise.resolve(new Set<string>()) : getAlreadySentSubscriptionIds(evaluationDate),
    isDbConfigured()
      ? db
          .query<AzureBudgetContactRow>(
            `SELECT
               "subscription_id" AS "subscriptionId",
               "subscription_name" AS "subscriptionName",
               "contact_emails" AS "contactEmails",
               "status"
             FROM "azure_subscription_budgets"
             WHERE "status" = 'BUDGETED'`
          )
          .catch((err: any) => {
            console.warn('[AzureDailyBurst] Could not query azure_subscription_budgets:', err?.message || err);
            return [] as AzureBudgetContactRow[];
          })
      : Promise.resolve([] as AzureBudgetContactRow[]),
    getAzureSubscriptionOwnerDirectory().catch((err: any) => {
      console.warn('[AzureDailyBurst] Owner directory lookup skipped:', err?.message || err);
      return new Map<string, AzureSubscriptionOwnerEntry>();
    }),
  ]);

  const { subscriptionsEvaluated, bursts } = detectDailyBursts(dayRows, prevMonthRows, {
    evaluationDate,
    previousMonth,
    daysInPreviousMonth,
    thresholdPercent: options?.thresholdPercent,
    minCostFloorOverride: options?.minCostFloorOverride,
  });

  const fallbackEmails = resolveAzureFallbackEmails(options?.fallbackEmail);
  const ccEmails = resolveGlobalAlertCcEmails(options?.ccEmail);

  let emailsSent = 0;
  let stagedCount = 0;
  let skippedAlreadySent = 0;
  let skippedNoRecipients = 0;
  let failedCount = 0;
  const results: BurstNotificationResult[] = [];
  const reviewMode = isAlertReviewMode();

  for (const burst of bursts) {
    const cleanId = cleanSubscriptionId(burst.subscriptionId);
    const recipientInfo = resolveBurstRecipients(
      burst.subscriptionId,
      burst.subscriptionName,
      azureBudgets,
      fallbackEmails,
      { syncedAzureBudgets, ownerDirectory }
    );

    if (!force && alreadySent.has(cleanId)) {
      skippedAlreadySent++;
      results.push({
        burst,
        recipients: recipientInfo.recipients,
        usedFallback: recipientInfo.usedFallback,
        skippedReason: 'ALREADY_SENT',
      });
      continue;
    }

    if (recipientInfo.recipients.length === 0) {
      skippedNoRecipients++;
      results.push({
        burst,
        recipients: [],
        usedFallback: true,
        skippedReason: 'NO_RECIPIENTS',
      });
      continue;
    }

    const { subject, html, text } = buildDailyBurstEmailContent(burst, recipientInfo);
    const safeSub = burst.subscriptionId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
    const previewFilename = `azure-daily-burst-${burst.evaluationDate}-${safeSub}-${Date.now()}.html`;

    if (!dryRun && reviewMode) {
      try {
        if (!fs.existsSync(BURST_LOG_DIR)) fs.mkdirSync(BURST_LOG_DIR, { recursive: true });
        const previewPath = path.join(BURST_LOG_DIR, previewFilename);
        fs.writeFileSync(previewPath, html, 'utf-8');

        const metricSummary = `${burst.percentOfPrevMonth.toFixed(1)}% of ${burst.previousMonth} (${burst.currentDayCost} / ${burst.previousMonthCost} ${burst.billingCurrency})`;
        const stageRes = await stageAlertForReview({
          alertKind: 'azure_daily_burst',
          dedupKey: `${burst.evaluationDate}:${cleanId || burst.subscriptionId}`,
          cloudProvider: 'azure',
          accountId: burst.subscriptionId,
          accountName: burst.subscriptionName,
          budgetName: null,
          scopeLabel: 'Subscription',
          evaluationPeriod: burst.evaluationDate,
          metricSummary,
          subject,
          intendedTo: recipientInfo.recipients,
          intendedCc: ccEmails,
          recipientSources: recipientInfo.sourcesUsed || [],
          usedFallback: recipientInfo.usedFallback,
          htmlContent: html,
          textContent: text,
        });

        recordEmailAudit({
          category: 'azure-daily-burst',
          source: 'azureDailyBurstService',
          to: recipientInfo.recipients,
          cc: ccEmails,
          subject,
          transport: 'review-queue',
          status: stageRes.staged ? 'staged' : 'failed',
          ...(stageRes.error ? { error: stageRes.error } : {}),
        });

        const stagedResult: EmailDeliveryResult = {
          sent: false,
          stagedForReview: stageRes.staged,
          previewed: true,
          transport: 'review-queue',
          recipients: recipientInfo.recipients,
          subject,
          previewPath,
          ...(stageRes.error ? { error: stageRes.error } : {}),
        };

        await recordBurstAlertAudit(burst, recipientInfo.recipients, recipientInfo.usedFallback, stagedResult);
        if (stageRes.staged) stagedCount++;
        else failedCount++;

        results.push({
          burst,
          recipients: recipientInfo.recipients,
          usedFallback: recipientInfo.usedFallback,
          emailResult: stagedResult,
        });
      } catch (err: any) {
        failedCount++;
        const failedResult: EmailDeliveryResult = {
          sent: false,
          stagedForReview: false,
          previewed: false,
          transport: 'review-queue',
          recipients: recipientInfo.recipients,
          subject,
          previewPath: '',
          error: err?.message || String(err),
        };
        await recordBurstAlertAudit(burst, recipientInfo.recipients, recipientInfo.usedFallback, failedResult);
        results.push({
          burst,
          recipients: recipientInfo.recipients,
          usedFallback: recipientInfo.usedFallback,
          emailResult: failedResult,
        });
      }
      continue;
    }

    try {
      const emailResult = await deliverHtmlEmail({
        recipients: recipientInfo.recipients,
        cc: ccEmails,
        subject,
        html,
        text,
        previewFilename,
        dryRun,
        auditCategory: 'azure-daily-burst',
        auditSource: 'azureDailyBurstService',
      });

      if (!dryRun) {
        await recordBurstAlertAudit(burst, recipientInfo.recipients, recipientInfo.usedFallback, emailResult);
        if (emailResult.sent) emailsSent++;
        else failedCount++;
      }

      results.push({
        burst,
        recipients: recipientInfo.recipients,
        usedFallback: recipientInfo.usedFallback,
        emailResult,
      });
    } catch (err: any) {
      failedCount++;
      const failedResult: EmailDeliveryResult = {
        sent: false,
        previewed: false,
        transport: 'preview',
        recipients: recipientInfo.recipients,
        subject,
        previewPath: '',
        error: err?.message || String(err),
      };
      if (!dryRun) {
        await recordBurstAlertAudit(burst, recipientInfo.recipients, recipientInfo.usedFallback, failedResult);
      }
      results.push({
        burst,
        recipients: recipientInfo.recipients,
        usedFallback: recipientInfo.usedFallback,
        emailResult: failedResult,
      });
    }
  }

  return {
    deliveryMode: getAlertDeliveryMode(),
    evaluationDate,
    previousMonth,
    subscriptionsEvaluated,
    burstsDetected: bursts.length,
    emailsSent,
    stagedCount,
    skippedAlreadySent,
    skippedNoRecipients,
    failedCount,
    results,
  };
}
