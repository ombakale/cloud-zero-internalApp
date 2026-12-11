import fs from 'fs';
import path from 'path';
import { execFileSync, execSync } from 'child_process';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import {
  CostExplorerClient,
  GetCostAndUsageCommand,
} from '@aws-sdk/client-cost-explorer';
import {
  OrganizationsClient,
  paginateListAccounts,
} from '@aws-sdk/client-organizations';
import {
  BudgetsClient,
  DescribeBudgetsCommand,
} from '@aws-sdk/client-budgets';
import { query, queryOne, isDbConfigured } from './server/db.ts';
import {
  renderEmailSafeSpendGraph,
  renderAiToolUsageSection,
  buildAwsAiUsage,
  type AiToolUsageSummary,
} from './report_charts_and_ai_helper.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const fmtCurrency = (n: number) =>
  `$${Number(n || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

interface MonthlySpendPoint {
  month: string;
  spend: number;
}

interface OverBudgetRow {
  rank: number;
  budgetName: string;
  accountName: string;
  accountId: string;
  limit: number;
  actualSpend: number;
  overSpend: number;
  utilizationPct: number;
}

interface TopSpendRow {
  rank: number;
  accountName: string;
  accountId: string;
  status: string;
  spend: number;
  sharePct: number;
}

export interface ReportData {
  payerAccountName: string;
  reportMonth: string;
  generatedAt: string;
  currentMonthSpend: number;
  previousMonthSpend: number;
  momPercentChange: number;
  totalBudget: number;
  remainingBudget: number;
  netVariance: number;
  overallUtilizationPct: number;
  activeBudgetCount: number;
  overBudgetCount: number;
  totalOverSpend: number;
  last6MonthsSpend: MonthlySpendPoint[];
  top5OverBudget: OverBudgetRow[];
  top5MostSpend: TopSpendRow[];
  aiUsage?: AiToolUsageSummary;
}

const META_TOKENS = new Set([
  'csa', 'dap', 'gbl', 'ind', 'us', 'uk', 'eu', 'apac', 'bfs', 'ins', 'tvl', 'oth',
  'prod', 'prd', 'dev', 'uat', 'poc', 'np', 'nonprod', 'test', 'qa', 'stg', 'dr', 'aws', 'sab', ' gis',
]);

function normalize(s: string): string {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function getTokens(s: string): string[] {
  return String(s || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 0);
}

function getCore(s: string): string {
  const tokens = getTokens(s);
  const core = tokens.filter((t) => !META_TOKENS.has(t));
  return (core.length > 0 ? core : tokens).join('');
}

function getDisplayAccountName(rawName?: string): string {
  const name = (rawName || process.env.AWS_ACCOUNT_NAME || '').trim();
  if (!name || /aws account 1/i.test(name) || /account-1/i.test(name) || /^account 1/i.test(name)) {
    return 'Enterprise Tenant';
  }
  return name;
}

function matchBudgetToAccount(
  budgetName: string,
  filterAccountIds: string[],
  linkedAccounts: Array<{ linkedAccountId: string; name: string; status: string }>
): { linkedAccountId: string; name: string } | null {
  if (filterAccountIds.length > 0) {
    const found = linkedAccounts.find((la) => la.linkedAccountId === filterAccountIds[0]);
    if (found) return found;
  }

  const bNorm = normalize(budgetName);
  const bTokens = getTokens(budgetName);
  const bSorted = [...bTokens].sort().join('|');
  const bCore = getCore(budgetName);

  // 1. Direct normalized or token-order-independent match
  let matched = linkedAccounts.find((la) => {
    const aNorm = normalize(la.name);
    const aTokens = getTokens(la.name);
    return (
      (aNorm.length > 0 &&
        (aNorm === bNorm ||
          aNorm.includes(bNorm) ||
          bNorm.includes(aNorm) ||
          bNorm.includes(la.linkedAccountId))) ||
      (aTokens.length > 0 && [...aTokens].sort().join('|') === bSorted)
    );
  });

  // 2. Core workload match
  if (!matched && bCore.length >= 3) {
    const candidates = linkedAccounts.filter((la) => {
      const aCore = getCore(la.name);
      return (
        aCore.length >= 3 &&
        (aCore === bCore ||
          (aCore.length >= 4 && bCore.length >= 4 && (aCore.includes(bCore) || bCore.includes(aCore))))
      );
    });
    if (candidates.length > 0) {
      matched = candidates.sort((a, b) => {
        const aShared = bTokens.filter((t) => getTokens(a.name).includes(t)).length;
        const bShared = bTokens.filter((t) => getTokens(b.name).includes(t)).length;
        return bShared - aShared;
      })[0];
    }
  }

  return matched || null;
}

function firstOfMonthStr(baseDate: Date, monthOffset: number): string {
  const d = new Date(
    Date.UTC(baseDate.getUTCFullYear(), baseDate.getUTCMonth() + monthOffset, 1)
  );
  return d.toISOString().slice(0, 10);
}

async function fetchReportDataFromAwsSdk(): Promise<ReportData> {
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID || '';
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY || '';
  const region = process.env.AWS_REGION || 'us-east-1';
  const rawPayerName =
    process.env.AWS_ACCOUNT_NAME ||
    process.env.AWS_ACCOUNT_1_NAME ||
    'account-1';
  const payerAccountName = getDisplayAccountName(rawPayerName);

  if (!accessKeyId || !secretAccessKey) {
    throw new Error('AWS credentials (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY) not found in .env');
  }

  const credentials = { accessKeyId, secretAccessKey };
  const ceClient = new CostExplorerClient({ region, credentials });
  const orgClient = new OrganizationsClient({ region, credentials });
  const budgetsClient = new BudgetsClient({ region, credentials });

  const matchId = rawPayerName.match(/\(([^)]+)\)/);
  const parsedDigits = matchId ? matchId[1].replace(/[^0-9]/g, '') : rawPayerName.replace(/[^0-9]/g, '');
  const payerAccountId =
    parsedDigits.length === 12
      ? parsedDigits
      : (process.env.AWS_PAYER_ACCOUNT_ID || 'account-1');

  const today = new Date();
  const startStr = firstOfMonthStr(today, -5);
  const endStr = firstOfMonthStr(today, 1);

  console.log('☁️ Fetching live data directly from AWS Cost Explorer, Organizations & Budgets APIs...');

  // 1. Fetch Linked Accounts from AWS Organizations
  const linkedAccounts: Array<{ linkedAccountId: string; name: string; status: string }> = [];
  const accountMap = new Map<string, { name: string; status: string }>();
  try {
    for await (const page of paginateListAccounts({ client: orgClient }, {})) {
      for (const acc of page.Accounts || []) {
        if (acc.Id) {
          const name = acc.Name || acc.Id;
          const status = acc.Status || 'ACTIVE';
          linkedAccounts.push({ linkedAccountId: acc.Id, name, status });
          accountMap.set(acc.Id, { name, status });
        }
      }
    }
  } catch (err: any) {
    console.warn('⚠️ Organizations API warning:', err.message);
  }

  // 2. Fetch Monthly Spend by Linked Account from Cost Explorer
  const ceRes = await ceClient.send(
    new GetCostAndUsageCommand({
      TimePeriod: { Start: startStr, End: endStr },
      Granularity: 'MONTHLY',
      Metrics: ['UnblendedCost'],
      GroupBy: [{ Type: 'DIMENSION', Key: 'LINKED_ACCOUNT' }],
    })
  );

  const monthTotals = new Map<string, number>();
  const monthAccountCosts = new Map<string, Map<string, number>>();

  for (const period of ceRes.ResultsByTime || []) {
    const month = (period.TimePeriod?.Start || '').slice(0, 7);
    let mTotal = 0;
    const accMap = new Map<string, number>();

    for (const grp of period.Groups || []) {
      const accId = grp.Keys?.[0] || 'Unknown';
      const cost = parseFloat(grp.Metrics?.UnblendedCost?.Amount || '0') || 0;
      mTotal += cost;
      accMap.set(accId, cost);
    }

    monthTotals.set(month, Number(mTotal.toFixed(2)));
    monthAccountCosts.set(month, accMap);
  }

  const months = Array.from(monthTotals.keys()).sort();
  const reportMonth = months[months.length - 1] || today.toISOString().slice(0, 7);
  const prevMonth = months.length > 1 ? months[months.length - 2] : '';

  const currentMonthSpend = monthTotals.get(reportMonth) || 0;
  const previousMonthSpend = prevMonth ? monthTotals.get(prevMonth) || 0 : 0;
  const momPercentChange =
    previousMonthSpend > 0
      ? Number((((currentMonthSpend - previousMonthSpend) / previousMonthSpend) * 100).toFixed(1))
      : 0;

  const currAccMap = monthAccountCosts.get(reportMonth) || new Map<string, number>();

  // 3. Fetch AWS Budgets
  const rawBudgets: any[] = [];
  let nextToken: string | undefined;
  do {
    const bRes: any = await budgetsClient.send(
      new DescribeBudgetsCommand({
        AccountId: payerAccountId,
        NextToken: nextToken,
      })
    );
    if (bRes.Budgets) rawBudgets.push(...bRes.Budgets);
    nextToken = bRes.NextToken;
  } while (nextToken);

  const extractLinkedIds = (b: any): string[] => {
    const ids = new Set<string>(Array.isArray(b?.CostFilters?.LinkedAccount) ? b.CostFilters.LinkedAccount : []);
    const walk = (expr: any) => {
      if (!expr || typeof expr !== 'object') return;
      if (expr.Dimensions?.Key === 'LINKED_ACCOUNT' && Array.isArray(expr.Dimensions.Values)) {
        expr.Dimensions.Values.forEach((v: string) => v && ids.add(String(v).trim()));
      }
      if (Array.isArray(expr.And)) expr.And.forEach(walk);
      if (Array.isArray(expr.Or)) expr.Or.forEach(walk);
      if (expr.Not) walk(expr.Not);
    };
    walk(b?.FilterExpression);
    return Array.from(ids);
  };

  let perAccountBudgetTotal = 0;
  let orgWideBudgetTotal = 0;
  for (const b of rawBudgets) {
    const lim = parseFloat(b.BudgetLimit?.Amount) || 0;
    const ids = extractLinkedIds(b);
    if (ids.length === 0 || /^org[-_\s]?total/i.test(String(b.BudgetName || '').trim())) {
      orgWideBudgetTotal += lim;
    } else {
      perAccountBudgetTotal += lim;
    }
  }
  const totalBudget = Number(
    (perAccountBudgetTotal > 0 ? perAccountBudgetTotal : orgWideBudgetTotal).toFixed(2)
  );
  const remainingBudget = Math.max(0, Number((totalBudget - currentMonthSpend).toFixed(2)));
  const netVariance = Number((totalBudget - currentMonthSpend).toFixed(2));
  const overallUtilizationPct =
    totalBudget > 0 ? Number(((currentMonthSpend / totalBudget) * 100).toFixed(1)) : 0;

  const evaluatedBudgets: OverBudgetRow[] = rawBudgets.map((b) => {
    const budgetName = b.BudgetName || 'Unnamed Budget';
    const limit = Number((parseFloat(b.BudgetLimit?.Amount) || 0).toFixed(2));
    const awsReportedSpend = Number(
      (parseFloat(b.CalculatedSpend?.ActualSpend?.Amount) || 0).toFixed(2)
    );

    const filterIds: string[] = b.CostFilters?.LinkedAccount || [];
    const matched = matchBudgetToAccount(budgetName, filterIds, linkedAccounts);
    const matchedSpend = matched ? currAccMap.get(matched.linkedAccountId) || 0 : 0;

    const actualSpend = Number(Math.max(awsReportedSpend, matchedSpend).toFixed(2));
    const overSpend = Number((actualSpend - limit).toFixed(2));
    const utilizationPct =
      limit > 0 ? Number(((actualSpend / limit) * 100).toFixed(1)) : 0;

    return {
      rank: 0,
      budgetName,
      accountName: matched?.name || budgetName,
      accountId: matched?.linkedAccountId || '—',
      limit,
      actualSpend,
      overSpend,
      utilizationPct,
    };
  });

  const strictlyOver = evaluatedBudgets
    .filter((b) => b.overSpend > 0)
    .sort((a, b) => b.overSpend - a.overSpend);

  const totalOverSpend = Number(
    strictlyOver.reduce((sum, b) => sum + b.overSpend, 0).toFixed(2)
  );

  // Sort by overSpend descending (or utilizationPct descending if fewer than 5 are strictly over)
  const sortedForTop5 = [...evaluatedBudgets].sort((a, b) => {
    const aOver = a.overSpend > 0 ? 1 : 0;
    const bOver = b.overSpend > 0 ? 1 : 0;
    if (aOver !== bOver) return bOver - aOver;
    if (aOver === 1) return b.overSpend - a.overSpend;
    return b.utilizationPct - a.utilizationPct || b.actualSpend - a.actualSpend;
  });

  const top5OverBudget = sortedForTop5.slice(0, 5).map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));

  // 4. Top 5 Accounts with Most Spend
  const topSpendList = Array.from(currAccMap.entries())
    .map(([accId, spend]) => {
      const meta = accountMap.get(accId);
      return {
        accountName: meta?.name || accId,
        accountId: accId,
        status: meta?.status || 'ACTIVE',
        spend: Number(spend.toFixed(2)),
      };
    })
    .sort((a, b) => b.spend - a.spend);

  const top5MostSpend: TopSpendRow[] = topSpendList.slice(0, 5).map((item, idx) => ({
    rank: idx + 1,
    accountName: item.accountName,
    accountId: item.accountId,
    status: item.status,
    spend: item.spend,
    sharePct:
      currentMonthSpend > 0
        ? Number(((item.spend / currentMonthSpend) * 100).toFixed(1))
        : 0,
  }));

  const last6MonthsSpend: MonthlySpendPoint[] = months.slice(-6).map((m) => ({
    month: m,
    spend: monthTotals.get(m) || 0,
  }));

  return {
    payerAccountName,
    reportMonth,
    generatedAt: new Date().toLocaleString('en-US', {
      dateStyle: 'long',
      timeStyle: 'short',
    }),
    currentMonthSpend,
    previousMonthSpend,
    momPercentChange,
    totalBudget,
    remainingBudget,
    netVariance,
    overallUtilizationPct,
    activeBudgetCount: rawBudgets.length,
    overBudgetCount: strictlyOver.length,
    totalOverSpend,
    last6MonthsSpend,
    top5OverBudget,
    top5MostSpend,
  };
}

async function fetchReportDataFromDb(): Promise<ReportData> {
  if (!isDbConfigured()) {
    throw new Error('Database is not configured (DATABASE_URL missing).');
  }

  const account =
    (await queryOne<{ id: number; name: string }>(
      `SELECT "id", "name" FROM "aws_accounts" WHERE "config_id" = $1 LIMIT 1`,
      ['account-1']
    )) ||
    (await queryOne<{ id: number; name: string }>(
      `SELECT "id", "name" FROM "aws_accounts" WHERE "is_primary" = true LIMIT 1`
    )) ||
    (await queryOne<{ id: number; name: string }>(
      `SELECT "id", "name" FROM "aws_accounts" LIMIT 1`
    ));

  if (!account) {
    throw new Error('No AWS account found in database.');
  }

  const latestRun = await queryOne<{ id: number; currentMonth: string | null }>(
    `SELECT "id", "current_month" AS "currentMonth"
     FROM "aws_report_runs"
     WHERE "account_id" = $1 AND "status" = 'success'
     ORDER BY "id" DESC
     LIMIT 1`,
    [account.id]
  );

  if (!latestRun) {
    throw new Error(`No successful report run found for account ${account.name}.`);
  }

  const reportRunId = latestRun.id;
  const reportMonth = latestRun.currentMonth || new Date().toISOString().slice(0, 7);

  const [momRows, budgetRows, monthlyTotals, linkedAccounts, monthCosts] = await Promise.all([
    query<{ month: string; totalCost: number; previousMonthCost: number | null; momPercentChange: number | null }>(
      `SELECT "month", "total_cost" AS "totalCost", "previous_month_cost" AS "previousMonthCost", "mom_percent_change" AS "momPercentChange"
       FROM "aws_mom_change"
       WHERE "report_run_id" = $1
       ORDER BY "id" ASC`,
      [reportRunId]
    ),
    query<{ budgetName: string; limitAmount: number; currentUsed: number }>(
      `SELECT "budget_name" AS "budgetName", "limit_amount" AS "limitAmount", "current_used" AS "currentUsed"
       FROM "aws_budgets_overview"
       WHERE "report_run_id" = $1
       ORDER BY "id" ASC`,
      [reportRunId]
    ),
    query<{ month: string; totalCost: number }>(
      `SELECT "month", "total_cost" AS "totalCost"
       FROM "aws_monthly_totals"
       WHERE "report_run_id" = $1
       ORDER BY "month" ASC`,
      [reportRunId]
    ),
    query<{ linkedAccountId: string; name: string | null; status: string | null }>(
      `SELECT "linked_account_id" AS "linkedAccountId", "name", "status"
       FROM "aws_linked_accounts"
       WHERE "account_id" = $1`,
      [account.id]
    ),
    query<{ linkedAccount: string; cost: number }>(
      `SELECT "linked_account" AS "linkedAccount", "cost"
       FROM "aws_cost_by_linked_account"
       WHERE "report_run_id" = $1 AND "month" = $2
       ORDER BY "cost" DESC`,
      [reportRunId, reportMonth]
    ),
  ]);

  const currentMomRow =
    momRows.find((r) => r.month === reportMonth) || momRows[momRows.length - 1];

  const currentMonthSpend = Number(
    currentMomRow?.totalCost ?? 0
  );
  const previousMonthSpend = Number(currentMomRow?.previousMonthCost ?? 0);
  const momPercentChange = Number(currentMomRow?.momPercentChange ?? 0);

  const last6MonthsSpend: MonthlySpendPoint[] = (
    monthlyTotals.length > 0
      ? monthlyTotals.map((m) => ({ month: m.month, spend: Number(m.totalCost || 0) }))
      : momRows.map((m) => ({ month: m.month, spend: Number(m.totalCost || 0) }))
  ).slice(-6);

  const totalBudget = budgetRows.reduce((sum, b) => sum + Number(b.limitAmount || 0), 0);
  const remainingBudget = Math.max(0, totalBudget - currentMonthSpend);
  const netVariance = totalBudget - currentMonthSpend;
  const overallUtilizationPct =
    totalBudget > 0 ? Number(((currentMonthSpend / totalBudget) * 100).toFixed(1)) : 0;

  const formattedLinked = linkedAccounts.map((la) => ({
    linkedAccountId: la.linkedAccountId,
    name: la.name || la.linkedAccountId,
    status: la.status || 'ACTIVE',
  }));

  const evaluatedBudgets: OverBudgetRow[] = budgetRows.map((b) => {
    const limit = Number(b.limitAmount || 0);
    const actualSpend = Number(b.currentUsed || 0);
    const overSpend = Number((actualSpend - limit).toFixed(2));
    const utilizationPct =
      limit > 0 ? Number(((actualSpend / limit) * 100).toFixed(1)) : 0;

    const matched = matchBudgetToAccount(b.budgetName, [], formattedLinked);

    return {
      rank: 0,
      budgetName: b.budgetName,
      accountName: matched?.name || b.budgetName,
      accountId: matched?.linkedAccountId || '—',
      limit,
      actualSpend,
      overSpend,
      utilizationPct,
    };
  });

  const strictlyOver = evaluatedBudgets
    .filter((b) => b.overSpend > 0)
    .sort((a, b) => b.overSpend - a.overSpend);

  const totalOverSpend = strictlyOver.reduce((sum, b) => sum + b.overSpend, 0);

  const sortedForTop5 = [...evaluatedBudgets].sort((a, b) => {
    const aOver = a.overSpend > 0 ? 1 : 0;
    const bOver = b.overSpend > 0 ? 1 : 0;
    if (aOver !== bOver) return bOver - aOver;
    if (aOver === 1) return b.overSpend - a.overSpend;
    return b.utilizationPct - a.utilizationPct || b.actualSpend - a.actualSpend;
  });

  const top5OverBudget = sortedForTop5.slice(0, 5).map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));

  const topSpendCandidates = monthCosts.map((c) => {
    const found = linkedAccounts.find(
      (la) => la.linkedAccountId === c.linkedAccount || la.name === c.linkedAccount
    );
    return {
      accountName: found?.name || c.linkedAccount,
      accountId: found?.linkedAccountId || c.linkedAccount,
      status: found?.status || 'ACTIVE',
      spend: Number(c.cost || 0),
    };
  });

  topSpendCandidates.sort((a, b) => b.spend - a.spend);

  const top5MostSpend: TopSpendRow[] = topSpendCandidates.slice(0, 5).map((item, idx) => ({
    rank: idx + 1,
    accountName: item.accountName,
    accountId: item.accountId,
    status: item.status,
    spend: item.spend,
    sharePct:
      currentMonthSpend > 0
        ? Number(((item.spend / currentMonthSpend) * 100).toFixed(1))
        : 0,
  }));

  return {
    payerAccountName: getDisplayAccountName(account?.name),
    reportMonth,
    generatedAt: new Date().toLocaleString('en-US', {
      dateStyle: 'long',
      timeStyle: 'short',
    }),
    currentMonthSpend,
    previousMonthSpend,
    momPercentChange,
    totalBudget,
    remainingBudget,
    netVariance,
    overallUtilizationPct,
    activeBudgetCount: budgetRows.length,
    overBudgetCount: strictlyOver.length,
    totalOverSpend,
    last6MonthsSpend,
    top5OverBudget,
    top5MostSpend,
  };
}

export async function fetchReportData(): Promise<ReportData> {
  try {
    return await fetchReportDataFromDb();
  } catch (dbErr: any) {
    console.warn(`⚠️ SQL Server unreachable (${dbErr.message?.split('\n')[0]}). Falling back to live AWS APIs...`);
    return await fetchReportDataFromAwsSdk();
  }
}

function renderRechartsSpendChart(
  points: MonthlySpendPoint[],
  currencySymbol: string = '$',
  brandColor: string = '#4f46e5',
  accentColor: string = '#c7d2fe'
): string {
  if (!points || points.length === 0) {
    return `<div style="text-align: center; color: #64748b; padding: 12px;">No historical monthly data available.</div>`;
  }

  const svgWidth = 640;
  const svgHeight = 135;
  const padLeft = 60;
  const padRight = 20;
  const padTop = 22;
  const padBottom = 26;

  const chartW = svgWidth - padLeft - padRight;
  const chartH = svgHeight - padTop - padBottom;

  const maxVal = Math.max(...points.map((p) => p.spend), 1);
  const yMax = Math.ceil((maxVal * 1.15) / 100) * 100;

  const avgVal = points.reduce((sum, p) => sum + p.spend, 0) / points.length;
  const avgY = padTop + chartH - (avgVal / yMax) * chartH;

  const yTicks = [0, yMax * 0.5, yMax];

  const formatShortCurrency = (val: number) => {
    if (val >= 1000000) return `${currencySymbol}${(val / 1000000).toFixed(1)}M`;
    if (val >= 1000) return `${currencySymbol}${(val / 1000).toFixed(1)}k`;
    return `${currencySymbol}${Math.round(val)}`;
  };

  const formatMonthName = (mStr: string) => {
    const [y, m] = mStr.split('-');
    if (!y || !m) return mStr;
    const d = new Date(Number(y), Number(m) - 1, 1);
    return d.toLocaleString('en-US', { month: 'short', year: '2-digit' });
  };

  const slotW = chartW / points.length;
  const barW = Math.min(42, Math.max(24, slotW * 0.55));

  const gridLines = yTicks
    .map((tick) => {
      const y = padTop + chartH - (tick / yMax) * chartH;
      return `
        <line x1="${padLeft}" y1="${y}" x2="${padLeft + chartW}" y2="${y}" stroke="#e2e8f0" stroke-dasharray="3 3" stroke-width="1" />
        <text x="${padLeft - 8}" y="${y + 3.5}" text-anchor="end" font-size="9" fill="#94a3b8" font-family="'Segoe UI', sans-serif">${formatShortCurrency(tick)}</text>
      `;
    })
    .join('');

  const bars = points
    .map((p, idx) => {
      const isLatest = idx === points.length - 1;
      const bH = Math.max(2, (p.spend / yMax) * chartH);
      const bX = padLeft + idx * slotW + (slotW - barW) / 2;
      const bY = padTop + chartH - bH;
      const fillColor = isLatest ? brandColor : accentColor;

      return `
        <g class="recharts-bar-group">
          <text x="${bX + barW / 2}" y="${bY - 6}" text-anchor="middle" font-size="9" font-weight="700" fill="${isLatest ? brandColor : '#475569'}" font-family="'Segoe UI', sans-serif">
            ${formatShortCurrency(p.spend)}
          </text>
          <rect x="${bX}" y="${bY}" width="${barW}" height="${bH}" rx="4" ry="4" fill="${fillColor}" />
          <text x="${bX + barW / 2}" y="${padTop + chartH + 16}" text-anchor="middle" font-size="9.5" font-weight="${isLatest ? '700' : '500'}" fill="${isLatest ? '#0f172a' : '#64748b'}" font-family="'Segoe UI', sans-serif">
            ${formatMonthName(p.month)}
          </text>
        </g>
      `;
    })
    .join('');

  const avgLine = `
    <line x1="${padLeft}" y1="${avgY}" x2="${padLeft + chartW}" y2="${avgY}" stroke="#f59e0b" stroke-dasharray="4 3" stroke-width="1.2" />
  `;

  return `
    <svg viewBox="0 0 ${svgWidth} ${svgHeight}" width="100%" height="${svgHeight}" style="overflow: visible; display: block;">
      ${gridLines}
      ${avgLine}
      <line x1="${padLeft}" y1="${padTop + chartH}" x2="${padLeft + chartW}" y2="${padTop + chartH}" stroke="#cbd5e1" stroke-width="1" />
      ${bars}
    </svg>
  `;
}

export function buildReportHtml(data: ReportData): string {
  const isNetOver = data.netVariance < 0;
  const utilizationBarWidth = Math.min(100, Math.max(0, data.overallUtilizationPct));
  const avg6MonthSpend =
    data.last6MonthsSpend && data.last6MonthsSpend.length > 0
      ? data.last6MonthsSpend.reduce((sum, p) => sum + p.spend, 0) / data.last6MonthsSpend.length
      : data.currentMonthSpend;

  const formatMonthLabel = (m: string) => {
    const [y, mo] = m.split('-');
    if (!y || !mo) return m;
    const d = new Date(Number(y), Number(mo) - 1, 1);
    return d.toLocaleString('en-US', { month: 'long', year: 'numeric' });
  };

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>AWS Cost & Budget Executive Summary - ${data.reportMonth}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 10mm 12mm 10mm 12mm;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    body {
      font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif;
      color: #0f172a;
      background: #ffffff;
      font-size: 11.5px;
      line-height: 1.38;
    }
    .header {
      background: linear-gradient(135deg, #0f172a 0%, #1e1b4b 60%, #312e81 100%);
      color: #ffffff;
      padding: 16px 20px;
      border-radius: 10px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 14px;
    }
    .header-title {
      font-size: 17px;
      font-weight: 800;
      letter-spacing: -0.3px;
    }
    .header-subtitle {
      font-size: 11px;
      color: #cbd5e1;
      margin-top: 2px;
    }
    .header-meta {
      text-align: right;
      font-size: 10.5px;
      color: #e2e8f0;
    }
    .badge-period {
      display: inline-block;
      background: rgba(99, 102, 241, 0.35);
      border: 1px solid rgba(165, 180, 252, 0.4);
      color: #ffffff;
      font-weight: 700;
      font-size: 10.5px;
      padding: 3px 9px;
      border-radius: 6px;
      margin-bottom: 3px;
    }
    .section {
      margin-bottom: 13px;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 13px 16px;
      background: #ffffff;
    }
    .section-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 10px;
      padding-bottom: 6px;
      border-bottom: 1px solid #f1f5f9;
    }
    .section-title {
      font-size: 12.5px;
      font-weight: 800;
      color: #0f172a;
      text-transform: uppercase;
      letter-spacing: 0.4px;
    }
    .section-subtitle {
      font-size: 10.5px;
      color: #64748b;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 10px;
      margin-bottom: 11px;
    }
    .kpi-card {
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 10px 12px;
      background: #f8fafc;
    }
    .kpi-card.highlight-indigo {
      background: #eef2ff;
      border-color: #c7d2fe;
    }
    .kpi-card.highlight-emerald {
      background: #ecfdf5;
      border-color: #a7f3d0;
    }
    .kpi-card.highlight-rose {
      background: #fff1f2;
      border-color: #fecdd3;
    }
    .kpi-label {
      font-size: 9.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      color: #475569;
      margin-bottom: 3px;
    }
    .kpi-value {
      font-size: 17px;
      font-weight: 800;
      color: #0f172a;
    }
    .kpi-value.rose {
      color: #e11d48;
    }
    .kpi-value.emerald {
      color: #059669;
    }
    .kpi-sub {
      font-size: 9.5px;
      color: #64748b;
      margin-top: 2px;
    }
    .progress-box {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 8px 12px;
    }
    .progress-top {
      display: flex;
      justify-content: space-between;
      font-size: 10.5px;
      font-weight: 600;
      margin-bottom: 5px;
    }
    .progress-track {
      width: 100%;
      height: 8px;
      background: #e2e8f0;
      border-radius: 999px;
      overflow: hidden;
    }
    .progress-fill {
      height: 100%;
      background: ${data.overallUtilizationPct > 100 ? '#e11d48' : '#4f46e5'};
      border-radius: 999px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11px;
    }
    th {
      background: #f8fafc;
      color: #475569;
      font-size: 9.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      padding: 7px 9px;
      text-align: left;
      border-bottom: 1px solid #cbd5e1;
    }
    th.right, td.right {
      text-align: right;
    }
    td {
      padding: 7.5px 9px;
      border-bottom: 1px solid #f1f5f9;
      color: #1e293b;
    }
    tr:last-child td {
      border-bottom: none;
    }
    .rank-pill {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 19px;
      height: 19px;
      border-radius: 50%;
      font-size: 9.5px;
      font-weight: 700;
      background: #e2e8f0;
      color: #334155;
    }
    .rank-pill.top {
      background: #fee2e2;
      color: #be123c;
    }
    .rank-pill.spend {
      background: #e0e7ff;
      color: #3730a3;
    }
    .mono {
      font-family: Consolas, 'Courier New', monospace;
      font-size: 10px;
      color: #64748b;
    }
    .badge-over {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 9.5px;
      font-weight: 700;
      background: #ffe4e6;
      color: #be123c;
    }
    .badge-warn {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 9.5px;
      font-weight: 700;
      background: #fef3c7;
      color: #b45309;
    }
    .badge-share {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 9.5px;
      font-weight: 700;
      background: #eef2ff;
      color: #4338ca;
    }
    .badge-avg {
      display: inline-block;
      padding: 3px 8px;
      border-radius: 6px;
      font-size: 9.5px;
      font-weight: 700;
      background: #fef3c7;
      color: #b45309;
      border: 1px solid #fde68a;
    }
    .footer {
      margin-top: 6px;
      text-align: center;
      font-size: 9.5px;
      color: #94a3b8;
    }
  </style>
</head>
<body>
  <!-- Header -->
  <table width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%; background: linear-gradient(135deg, #1e1b4b 0%, #312e81 50%, #4f46e5 100%); color: #ffffff; padding: 16px 20px; border-radius: 10px; margin-bottom: 14px;">
    <tr>
      <td align="left" style="vertical-align: middle;">
        <div style="font-size: 17px; font-weight: 800; letter-spacing: -0.3px; color: #ffffff;">Cloud Cost Intelligence — Executive Budget &amp; Spend Report</div>
        <div style="font-size: 11px; color: #c7d2fe; margin-top: 2px;">Account: ${getDisplayAccountName(data.payerAccountName)}</div>
      </td>
      <td align="right" style="vertical-align: middle;">
        <div style="display: inline-block; background: rgba(99, 102, 241, 0.35); border: 1px solid rgba(199, 210, 254, 0.4); color: #ffffff; font-weight: 700; font-size: 10.5px; padding: 3px 9px; border-radius: 6px; margin-bottom: 3px;">
          Billing Period: ${formatMonthLabel(data.reportMonth)}
        </div>
        <div style="font-size: 10px; color: #e0e7ff;">Generated: ${data.generatedAt}</div>
      </td>
    </tr>
  </table>

  <!-- Section 1: Current Spend vs Total Budget -->
  <div class="section">
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom: 10px; padding-bottom: 6px; border-bottom: 1px solid #f1f5f9;">
      <tr>
        <td align="left">
          <div class="section-title">1. Current Spend vs. Total Budget Summary</div>
          <div class="section-subtitle">Organization-wide monthly spend compared against configured AWS Budgets</div>
        </td>
      </tr>
    </table>

    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%; border-collapse: separate; border-spacing: 8px 0; margin-bottom: 11px;">
      <tr>
        <td width="25%" style="vertical-align: top; border: 1px solid #c7d2fe; border-radius: 8px; padding: 10px 12px; background: #eef2ff;">
          <div class="kpi-label">Current Month Spend</div>
          <div class="kpi-value">${fmtCurrency(data.currentMonthSpend)}</div>
          <div class="kpi-sub">Prior Month: ${fmtCurrency(data.previousMonthSpend)} (${data.momPercentChange >= 0 ? '+' : ''}${data.momPercentChange.toFixed(1)}% MoM)</div>
        </td>
        <td width="25%" style="vertical-align: top; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 12px; background: #f8fafc;">
          <div class="kpi-label">Total Budget</div>
          <div class="kpi-value">${fmtCurrency(data.totalBudget)}</div>
          <div class="kpi-sub">Across ${data.activeBudgetCount} active AWS budgets</div>
        </td>
        <td width="25%" style="vertical-align: top; border: 1px solid ${data.remainingBudget > 0 ? '#a7f3d0' : '#fecdd3'}; border-radius: 8px; padding: 10px 12px; background: ${data.remainingBudget > 0 ? '#ecfdf5' : '#fff1f2'};">
          <div class="kpi-label">Remaining Budget</div>
          <div class="kpi-value ${data.remainingBudget > 0 ? 'emerald' : 'rose'}">${fmtCurrency(data.remainingBudget)}</div>
          <div class="kpi-sub">${
            isNetOver
              ? `Net Variance: -${fmtCurrency(Math.abs(data.netVariance))} (Exceeded)`
              : `Available before reaching total cap`
          }</div>
        </td>
        <td width="25%" style="vertical-align: top; border: 1px solid #fecdd3; border-radius: 8px; padding: 10px 12px; background: #fff1f2;">
          <div class="kpi-label">Total Over-Spend</div>
          <div class="kpi-value rose">+${fmtCurrency(data.totalOverSpend)}</div>
          <div class="kpi-sub">Across ${data.overBudgetCount} breached budgets</div>
        </td>
      </tr>
    </table>

    <div class="progress-box" style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 12px;">
      <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom: 5px;">
        <tr>
          <td align="left" style="font-size: 10.5px; font-weight: 600; color: #334155;">
            Overall Budget Consumption (${fmtCurrency(data.currentMonthSpend)} of ${fmtCurrency(data.totalBudget)})
          </td>
          <td align="right" style="color: ${data.overallUtilizationPct > 100 ? '#be123c' : '#4338ca'}; font-weight: 800; font-size: 10.5px;">
            ${data.overallUtilizationPct.toFixed(1)}% Utilized
          </td>
        </tr>
      </table>
      <table width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%; height: 8px; background: #e2e8f0; border-radius: 999px; overflow: hidden;">
        <tr>
          <td width="${utilizationBarWidth}%" style="height: 8px; background: ${data.overallUtilizationPct > 100 ? '#e11d48' : '#4338ca'}; border-radius: 999px;"></td>
          <td width="${Math.max(0, 100 - utilizationBarWidth)}%" style="height: 8px; background: #e2e8f0;"></td>
        </tr>
      </table>
    </div>
  </div>

  <!-- Section 2: 6-Month Spending Trend (Email & PDF Safe Bar Graph) -->
  <div class="section">
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom: 10px; padding-bottom: 6px; border-bottom: 1px solid #f1f5f9;">
      <tr>
        <td align="left">
          <div class="section-title">2. Monthly Spend Graph (6-Month Progression)</div>
          <div class="section-subtitle">Monthly spend progression with MoM delta and 6-month historical average</div>
        </td>
        <td align="right">
          <span class="badge-avg" style="display: inline-block; background: #f0fdf4; border: 1px solid #bbf7d0; color: #166534; font-size: 10px; font-weight: 700; padding: 3px 8px; border-radius: 6px;">
            6-Month Avg: ${fmtCurrency(avg6MonthSpend)}/mo
          </span>
        </td>
      </tr>
    </table>
    <div style="width: 100%; padding: 2px 0;">
      ${renderEmailSafeSpendGraph(data.last6MonthsSpend, {
        currencySymbol: '$',
        brandColor: '#4f46e5',
        accentColor: '#a5b4fc',
        budgetLimit: data.totalBudget,
      })}
    </div>
  </div>

  <!-- Section 3: Top 5 Accounts Over Budget -->
  <div class="section">
    <div class="section-header">
      <div>
        <div class="section-title">3. Top 5 Accounts That Are Over Budget</div>
        <div class="section-subtitle">Accounts ranked by dollar spend above their assigned monthly budget limit</div>
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th style="width: 45px;">Rank</th>
          <th>Budget / Account Name</th>
          <th>Account ID</th>
          <th class="right">Monthly Budget</th>
          <th class="right">Current Spend</th>
          <th class="right">Variance ($)</th>
          <th class="right">Utilization</th>
        </tr>
      </thead>
      <tbody>
        ${data.top5OverBudget
          .map((row) => {
            const isOver = row.overSpend > 0;
            const varianceStr = isOver
              ? `+${fmtCurrency(row.overSpend)}`
              : `-${fmtCurrency(Math.abs(row.overSpend))}`;
            return `
        <tr>
          <td><span class="rank-pill ${isOver ? 'top' : ''}">${row.rank}</span></td>
          <td><strong>${row.budgetName}</strong></td>
          <td class="mono">${row.accountId}</td>
          <td class="right">${fmtCurrency(row.limit)}</td>
          <td class="right"><strong>${fmtCurrency(row.actualSpend)}</strong></td>
          <td class="right" style="color: ${isOver ? '#be123c' : '#475569'}; font-weight: 700;">${varianceStr}</td>
          <td class="right"><span class="${isOver ? 'badge-over' : 'badge-warn'}">${row.utilizationPct.toFixed(1)}%</span></td>
        </tr>`;
          })
          .join('')}
      </tbody>
    </table>
  </div>

  <!-- Section 4: Top 5 Accounts with Most Spend -->
  <div class="section">
    <div class="section-header">
      <div>
        <div class="section-title">4. Top 5 Accounts with Most Spend</div>
        <div class="section-subtitle">Highest-spending linked member accounts in ${formatMonthLabel(data.reportMonth)}</div>
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th style="width: 45px;">Rank</th>
          <th>Linked Account Name</th>
          <th>Account ID</th>
          <th>Status</th>
          <th class="right">Current Month Spend</th>
          <th class="right">Share of Total Spend</th>
        </tr>
      </thead>
      <tbody>
        ${data.top5MostSpend
          .map(
            (row) => `
        <tr>
          <td><span class="rank-pill spend">${row.rank}</span></td>
          <td><strong>${row.accountName}</strong></td>
          <td class="mono">${row.accountId}</td>
          <td style="color: #059669; font-weight: 600; font-size: 10px;">${row.status}</td>
          <td class="right"><strong>${fmtCurrency(row.spend)}</strong></td>
          <td class="right"><span class="badge-share">${row.sharePct.toFixed(1)}%</span></td>
        </tr>`
          )
          .join('')}
      </tbody>
    </table>
  </div>

  ${renderAiToolUsageSection(
    data.aiUsage ||
      buildAwsAiUsage(
        [],
        data.reportMonth,
        '',
        data.currentMonthSpend
      ),
    {
      sectionNumber: 5,
      cloudName: 'AWS',
      currencySymbol: '$',
      brandColor: '#4f46e5',
    }
  )}

  <div class="footer">
    Confidential — CloudZero Cloud Cost Intelligence &amp; FinOps Governance Platform
  </div>
</body>
</html>`;
}

function toWindowsPath(filePath: string): string {
  if (/^[A-Za-z]:[\\/]/.test(filePath) || filePath.startsWith('\\\\')) {
    return filePath;
  }

  try {
    const converted = execSync(`wslpath -w "${filePath.replace(/"/g, '\\"')}"`, {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'ignore'],
    }).trim();
    if (converted) return converted;
  } catch {}

  const mntMatch = filePath.match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
  if (mntMatch) {
    const drive = mntMatch[1].toUpperCase();
    const rest = mntMatch[2].replace(/\//g, '\\');
    return `${drive}:\\${rest}`;
  }

  const distro = process.env.WSL_DISTRO_NAME || 'Ubuntu';
  const winLinuxPath = filePath.replace(/\//g, '\\');
  return `\\\\wsl.localhost\\${distro}${winLinuxPath}`;
}

function findEdgeExecutable(): string | null {
  if (process.env.BROWSER_PATH && fs.existsSync(process.env.BROWSER_PATH)) {
    return process.env.BROWSER_PATH;
  }
  if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN)) {
    return process.env.CHROME_BIN;
  }

  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/msedge',
    '/snap/bin/chromium',
    '/mnt/c/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe',
    '/mnt/c/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export async function generateAwsReport(options: { htmlOnly?: boolean } = {}): Promise<{
  htmlPath: string;
  pdfPath?: string;
  data: ReportData;
}> {
  console.log('📊 Fetching AWS Spend & Budget metrics...');
  const data = await fetchReportData();

  const outputDir = path.resolve(__dirname, '../cost-dashboard');
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const htmlPath = path.join(outputDir, 'AWS_Manager_Cost_Budget_Report.html');
  const pdfPath = path.join(outputDir, 'AWS_Manager_Cost_Budget_Report.pdf');

  const html = buildReportHtml(data);
  fs.writeFileSync(htmlPath, html, 'utf-8');

  if (options.htmlOnly || process.argv.includes('--html-only')) {
    console.log(`✅ Executive HTML report successfully generated at:\n   ${htmlPath}`);
    return { htmlPath, data };
  }

  const browserExe = findEdgeExecutable();
  if (!browserExe) {
    console.warn(
      `⚠️ Could not find Microsoft Edge or Google Chrome to render PDF automatically.\n   Executive HTML report has been preserved at:\n   ${htmlPath}`
    );
    return { htmlPath, data };
  }

  const isWindowsExe =
    browserExe.toLowerCase().endsWith('.exe') ||
    browserExe.startsWith('/mnt/') ||
    process.platform === 'win32';

  const inputTarget = isWindowsExe ? toWindowsPath(htmlPath) : htmlPath;
  const outputTarget = isWindowsExe ? toWindowsPath(pdfPath) : pdfPath;

  console.log(`🖨️ Rendering AWS PDF via ${path.basename(browserExe)}...`);
  execFileSync(browserExe, [
    '--headless',
    '--no-sandbox',
    '--disable-gpu',
    '--no-pdf-header-footer',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--disable-background-networking',
    '--log-level=3',
    `--print-to-pdf=${outputTarget}`,
    inputTarget,
  ], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });

  console.log(`✅ AWS PDF successfully generated at:\n   ${pdfPath}`);
  return { htmlPath, pdfPath, data };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  generateAwsReport()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('❌ Failed to generate AWS PDF report:', err.message);
      process.exit(1);
    });
}
