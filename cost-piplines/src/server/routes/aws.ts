import { Router, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { CostExplorerClient, GetCostAndUsageCommand } from '@aws-sdk/client-cost-explorer';
import { OrganizationsClient, DescribeAccountCommand, paginateListAccounts, ListTagsForResourceCommand } from '@aws-sdk/client-organizations';
import { query, queryOne, execute, isDbConfigured } from '../db.ts';

const router = Router();

function getAwsCredentials(configId: string) {
  if (configId === 'account-2') {
    if (process.env.AWS_ACCOUNT_2_ACCESS_KEY_ID && process.env.AWS_ACCOUNT_2_SECRET_ACCESS_KEY) {
      return {
        accessKeyId: process.env.AWS_ACCOUNT_2_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_ACCOUNT_2_SECRET_ACCESS_KEY,
        region: process.env.AWS_ACCOUNT_2_REGION || process.env.AWS_REGION || 'us-east-1',
      };
    }
  }
  if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
    return {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      region: process.env.AWS_REGION || 'us-east-1',
    };
  }
  return null;
}

export interface OrgAccountMeta {
  id: string;
  name?: string;
  email?: string;
  status?: string;
  joinedMethod?: string;
  joinedTimestamp?: string;
  ownerName?: string;
  ownerEmails?: string[];
  wbsCode?: string;
}

const orgAccountsCache = new Map<string, { fetchedAt: number; data: Map<string, OrgAccountMeta> }>();
const orgAccountsInflight = new Map<string, Promise<Map<string, OrgAccountMeta>>>();
const ORG_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes

export function warmOrgAccountsCache(): void {
  for (const configId of ['account-1', 'account-2']) {
    getOrgAccountsMetadata(configId).catch(() => {});
  }
}

export function getCurrentWeekBounds(now = new Date()) {
  const dayOfWeek = now.getDay(); // 0 (Sun) .. 6 (Sat)
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMonday, 0, 0, 0, 0);
  const weekEnd = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 6, 23, 59, 59, 999);
  const fmtShort = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const weekLabel = `${fmtShort(weekStart)} – ${fmtShort(weekEnd)}, ${weekEnd.getFullYear()}`;
  return { weekStart, weekEnd, weekLabel };
}

export async function getOrgAccountsMetadata(configId: string, dbAccountId?: number): Promise<Map<string, OrgAccountMeta>> {
  const cacheKey = configId || 'account-1';
  const cached = orgAccountsCache.get(cacheKey);
  const isFresh = Boolean(cached && Date.now() - cached.fetchedAt < ORG_CACHE_TTL_MS && cached.data.size > 0);
  if (isFresh) {
    return cached!.data;
  }

  const creds = getAwsCredentials(cacheKey);
  if (!creds) {
    return cached?.data || new Map();
  }

  const startFetch = (): Promise<Map<string, OrgAccountMeta>> => {
    const existingInflight = orgAccountsInflight.get(cacheKey);
    if (existingInflight) return existingInflight;

    const promise = (async () => {
      try {
        const orgClient = new OrganizationsClient({
          region: creds.region,
          credentials: {
            accessKeyId: creds.accessKeyId,
            secretAccessKey: creds.secretAccessKey,
          },
        });

        const metaMap = new Map<string, OrgAccountMeta>();
        const accountList: Array<{ id: string; name?: string; email?: string; status?: string; joinedMethod?: string; joinedTimestamp?: string }> = [];

        for await (const page of paginateListAccounts({ client: orgClient }, {})) {
          for (const acc of page.Accounts || []) {
            if (acc.Id) {
              const joinedIso = acc.JoinedTimestamp ? new Date(acc.JoinedTimestamp).toISOString() : undefined;
              const item = {
                id: acc.Id,
                name: acc.Name,
                email: acc.Email,
                status: acc.Status,
                joinedMethod: acc.JoinedMethod,
                joinedTimestamp: joinedIso,
              };
              accountList.push(item);
              metaMap.set(acc.Id, { ...item });
            }
          }
        }

        // Concurrently fetch tags in batches of 10 for Owner Name and WBS Code
        const BATCH_SIZE = 10;
        for (let i = 0; i < accountList.length; i += BATCH_SIZE) {
          const chunk = accountList.slice(i, i + BATCH_SIZE);
          await Promise.all(
            chunk.map(async (acc) => {
              try {
                const tagRes = await orgClient.send(new ListTagsForResourceCommand({ ResourceId: acc.id }));
                const tags = tagRes.Tags || [];
                let ownerName: string | undefined;
                let wbsCode: string | undefined;
                const ownerEmailSet = new Set<string>();
                if (acc.email) {
                  const accEmails = acc.email.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || [];
                  for (const em of accEmails) ownerEmailSet.add(em.toLowerCase());
                }

                for (const t of tags) {
                  const k = (t.Key || '').trim().toLowerCase();
                  const v = (t.Value || '').trim();
                  if (!v) continue;

                  // Collect email addresses from owner/contact/POC/manager/requestor/email tags
                  if (/(owner|contact|poc|spoc|manager|request(?:or|er)|email|lead)/i.test(k)) {
                    const tagEmails = v.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || [];
                    for (const em of tagEmails) ownerEmailSet.add(em.toLowerCase());
                  }

                  // Owner Name detection: "Owner Name", "Owner Name:", "Owner", "Point-of-Contact Name"
                  if (!ownerName) {
                    if (k === 'owner name' || k === 'owner name:' || k === 'owner' || k === 'account owner') {
                      ownerName = v;
                    } else if (k === 'point-of-contact name' || k === 'contact name') {
                      ownerName = v;
                    }
                  }

                  // WBS / Project Code detection: "wbs", "wbs code", "wbscode", "project code", "ledgercode", "prcode"
                  if (!wbsCode) {
                    if (k.includes('wbs') || k === 'wbs code' || k === 'wbscode') {
                      wbsCode = v;
                    } else if (k === 'ledgercode' || k.includes('prcode') || k === 'project code' || k === 'costcenter' || k === 'cost center') {
                      wbsCode = v;
                    }
                  }
                }

                const existing = metaMap.get(acc.id);
                if (existing) {
                  if (ownerName) existing.ownerName = ownerName;
                  if (ownerEmailSet.size > 0) existing.ownerEmails = Array.from(ownerEmailSet);
                  if (wbsCode) existing.wbsCode = wbsCode;
                }
              } catch {
                // ignore tag fetch failures on individual accounts
              }
            })
          );
        }

        if (metaMap.size > 0) {
          orgAccountsCache.set(cacheKey, { fetchedAt: Date.now(), data: metaMap });

          // Background sync JoinedTimestamp -> firstSeenAt in PostgreSQL if DB is available
          if (isDbConfigured() && dbAccountId) {
            Promise.all(
              Array.from(metaMap.values())
                .filter((m) => m.joinedTimestamp)
                .map((m) =>
                  execute(
                    `UPDATE "aws_linked_accounts"
                     SET "first_seen_at" = $1
                     WHERE "account_id" = $2 AND "linked_account_id" = $3`,
                    [new Date(m.joinedTimestamp!), dbAccountId, m.id]
                  ).catch(() => null)
                )
            ).catch(() => null);
          }
        }

        return metaMap;
      } catch (err: any) {
        console.warn(`[AWS Orgs Metadata] Could not list accounts for ${cacheKey}:`, err.message);
        return cached?.data || new Map();
      } finally {
        orgAccountsInflight.delete(cacheKey);
      }
    })();

    orgAccountsInflight.set(cacheKey, promise);
    return promise;
  };

  // Stale-while-revalidate: serve stale cache immediately and refresh in background
  if (cached && cached.data.size > 0) {
    startFetch().catch(() => {});
    return cached.data;
  }

  return startFetch();
}


async function getLatestRunForAccount(accountParam: string | string[] | any) {
  if (!isDbConfigured()) return null;
  const configId = accountParam ? String(accountParam).replace('/data/accounts/', '').replace('/data', '') || 'account-1' : 'account-1';
  const altConfigId = configId === 'default' ? 'account-1' : configId;

  let account = await queryOne<{
    id: number;
    configId: string;
    name: string;
    awsAccountId: string | null;
    region: string | null;
    isPrimary: boolean;
    isActive: boolean;
  }>(
    `SELECT "id", "config_id" AS "configId", "name", "aws_account_id" AS "awsAccountId",
            "region", "is_primary" AS "isPrimary", "is_active" AS "isActive"
     FROM "aws_accounts"
     WHERE "config_id" = $1 OR "config_id" = $2
     LIMIT 1`,
    [configId, altConfigId]
  );

  if (!account) {
    account =
      (await queryOne(
        `SELECT "id", "config_id" AS "configId", "name", "aws_account_id" AS "awsAccountId",
                "region", "is_primary" AS "isPrimary", "is_active" AS "isActive"
         FROM "aws_accounts"
         WHERE "is_primary" = true
         LIMIT 1`
      )) ||
      (await queryOne(
        `SELECT "id", "config_id" AS "configId", "name", "aws_account_id" AS "awsAccountId",
                "region", "is_primary" AS "isPrimary", "is_active" AS "isActive"
         FROM "aws_accounts"
         LIMIT 1`
      ));
  }

  if (!account) return null;

  const latestRun = await queryOne<{
    id: number;
    accountId: number;
    runStamp: string;
    status: string;
    currentMonth: string | null;
  }>(
    `SELECT "id", "account_id" AS "accountId", "run_stamp" AS "runStamp", "status", "current_month" AS "currentMonth"
     FROM "aws_report_runs"
     WHERE "account_id" = $1 AND "status" = 'success'
     ORDER BY "id" DESC
     LIMIT 1`,
    [account.id]
  );

  return { account, run: latestRun };
}

// 1. Get list of configured AWS accounts from PostgreSQL
router.get('/accounts', async (req: Request, res: Response) => {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({ error: 'DATABASE_NOT_CONFIGURED', message: 'PostgreSQL connection not initialized.' });
    }
    const accounts = await query<{
      id: number;
      configId: string;
      name: string;
      awsAccountId: string | null;
      isPrimary: boolean;
    }>(
      `SELECT "id", "config_id" AS "configId", "name", "aws_account_id" AS "awsAccountId", "is_primary" AS "isPrimary"
       FROM "aws_accounts"
       WHERE "is_active" = true
       ORDER BY "id" ASC`
    );

    if (!accounts || accounts.length === 0) {
      return res.status(404).json({ error: 'NO_AWS_ACCOUNTS', message: 'No active AWS accounts configured in database.' });
    }

    const formatted = accounts.map((a) => {
      let accountName = a.name;
      let accountId = a.awsAccountId || '';
      const match = a.name.match(/\(([^)]+)\)/);
      if (match) {
        accountId = match[1];
        accountName = a.name.replace(/\s*\([^)]+\)/, '').trim();
      }

      // Friendly display mapping:
      // account-2 -> AWS Secondary
      // account-1 -> AWS Primary
      const cleanId = (accountId || a.awsAccountId || '').replace(/[^0-9]/g, '');
      if (cleanId === 'account-2' || a.configId === 'account-2') {
        accountName = 'AWS Secondary';
      } else if (cleanId === 'account-1' || a.configId === 'account-1' || a.isPrimary) {
        accountName = 'AWS Primary';
      }

      const formattedName = accountId ? `${accountName} (${accountId})` : accountName;

      return {
        id: a.configId,
        name: formattedName,
        accountId: accountId || a.configId,
        accountName: accountName,
        path: a.isPrimary ? '/data' : `/data/accounts/${a.configId}`,
      };
    });

    res.json(formatted);
  } catch (err: any) {
    console.error('Error fetching AWS accounts:', err.message);
    res.status(500).json({ error: 'DB_ERROR', message: err.message });
  }
});

// 2. Dynamic AWS Dataset endpoint (returns data shaped for dashboard components)
router.get('/dataset/:filename', async (req: Request, res: Response) => {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({ error: 'DATABASE_NOT_CONFIGURED' });
    }

    const rawFilename = req.params.filename || '';
    const cleanFilename = rawFilename.toLowerCase().replace(/\.csv$/, '').replace(/\.json$/, '');
    const accountParam = req.query.account || req.query.path || 'account-1';
    const targetMonth = req.query.month ? String(req.query.month).trim() : null;

    const accountContext = await getLatestRunForAccount(accountParam);
    if (!accountContext || !accountContext.run) {
      return res.status(404).json({ error: 'NO_RUN_FOUND', message: 'No AWS report run found in database' });
    }

    const { account, run } = accountContext;
    const reportRunId = run.id;

    switch (cleanFilename) {
      case 'mom_change': {
        const records = await query<{
          month: string;
          totalCost: number;
          previousMonthCost: number | null;
          difference: number | null;
          momPercentChange: number | null;
        }>(
          `SELECT "month", "total_cost" AS "totalCost", "previous_month_cost" AS "previousMonthCost",
                  "difference", "mom_percent_change" AS "momPercentChange"
           FROM "aws_mom_change"
           WHERE "report_run_id" = $1
           ORDER BY "id" ASC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          'Total Cost': Number(r.totalCost),
          'Previous Month Cost': r.previousMonthCost !== null ? Number(r.previousMonthCost) : '',
          Difference: r.difference !== null ? Number(r.difference) : '',
          'MoM % Change': r.momPercentChange !== null ? Number(r.momPercentChange) : '',
        }));
        return res.json(mapped);
      }

      case 'monthly_totals_last_6_months': {
        const records = await query<{ month: string; totalCost: number }>(
          `SELECT "month", "total_cost" AS "totalCost"
           FROM "aws_monthly_totals"
           WHERE "report_run_id" = $1
           ORDER BY "id" ASC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          'Total Cost': Number(r.totalCost),
        }));
        return res.json(mapped);
      }

      case 'current_month_total': {
        const record = await queryOne<{ totalCost: number }>(
          `SELECT "total_cost" AS "totalCost"
           FROM "aws_monthly_totals"
           WHERE "report_run_id" = $1 AND "is_current_month" = true
           LIMIT 1`,
          [reportRunId]
        );
        return res.json([{ 'Total Cost': Number(record?.totalCost || 0) }]);
      }

      case 'top_10_services': {
        const records = await query<{ service: string; cost: number }>(
          `SELECT "service", "cost"
           FROM "aws_top_services"
           WHERE "report_run_id" = $1
           ORDER BY "rank" ASC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Service: r.service,
          Cost: Number(r.cost),
          'Total Cost': Number(r.cost),
        }));
        return res.json(mapped);
      }

      case 'latest_month_services': {
        let records = run.currentMonth
          ? await query<{ service: string; cost: number }>(
              `SELECT "service", "cost"
               FROM "aws_cost_by_service"
               WHERE "report_run_id" = $1 AND "month" = $2
               ORDER BY "cost" DESC`,
              [reportRunId, run.currentMonth]
            )
          : [];
        if (records.length === 0) {
          records = await query<{ service: string; cost: number }>(
            `SELECT "service", "cost"
             FROM "aws_cost_by_service"
             WHERE "report_run_id" = $1
             ORDER BY "month" DESC, "cost" DESC`,
            [reportRunId]
          );
        }
        if (records.length === 0) {
          const topServices = await query<{ service: string; cost: number }>(
            `SELECT "service", "cost"
             FROM "aws_top_services"
             WHERE "report_run_id" = $1
             ORDER BY "rank" ASC`,
            [reportRunId]
          );
          if (topServices.length > 0) {
            return res.json(topServices.map((t) => ({ Service: t.service, Cost: Number(t.cost) })));
          }
        }
        const mapped = records.map((r) => ({
          Service: r.service,
          Cost: Number(r.cost),
        }));
        return res.json(mapped);
      }

      case 'cost_by_service_wide': {
        const records = await query<{ month: string; service: string; cost: number }>(
          `SELECT "month", "service", "cost"
           FROM "aws_cost_by_service"
           WHERE "report_run_id" = $1
           ORDER BY "month" ASC, "cost" DESC`,
          [reportRunId]
        );

        if (records.length === 0) {
          try {
            const configId = account.configId || 'account-1';
            let csvPath = path.join(process.cwd(), 'AWSReports', 'accounts', configId, 'latest', 'cost_by_service_wide.csv');
            if (!fs.existsSync(csvPath)) {
              csvPath = path.join(process.cwd(), 'AWSReports', 'latest', 'cost_by_service_wide.csv');
            }
            if (fs.existsSync(csvPath)) {
              const content = fs.readFileSync(csvPath, 'utf-8');
              const lines = content.split(/\r?\n/).filter((l) => l.trim().length > 0);
              if (lines.length >= 2) {
                const headers = lines[0].split(',').map((h) => h.trim());
                const parsedRows = lines.slice(1).map((line) => {
                  const vals = line.split(',').map((v) => v.trim());
                  const row: Record<string, any> = {};
                  headers.forEach((h, idx) => {
                    const numVal = Number(vals[idx]);
                    row[h] = isNaN(numVal) ? vals[idx] : numVal;
                  });
                  return row;
                });
                return res.json(parsedRows);
              }
            }
          } catch (e) {
            // fallback gracefully
          }
        }

        const monthsSet = new Set<string>();
        const serviceMap: Record<string, Record<string, number>> = {};

        records.forEach((r) => {
          monthsSet.add(r.month);
          if (!serviceMap[r.service]) serviceMap[r.service] = {};
          serviceMap[r.service][r.month] = Number(r.cost);
        });

        const sortedMonths = Array.from(monthsSet).sort();
        const wide = Object.keys(serviceMap).map((srv) => {
          const row: Record<string, any> = { Service: srv };
          let total = 0;
          sortedMonths.forEach((m) => {
            const val = serviceMap[srv][m] || 0;
            row[m] = val;
            total += val;
          });
          row['Total Cost'] = total;
          return row;
        });

        wide.sort((a, b) => b['Total Cost'] - a['Total Cost']);
        return res.json(wide);
      }

      case 'cost_by_linked_account_wide': {
        const records = await query<{ linkedAccount: string; month: string; cost: number }>(
          `SELECT "linked_account" AS "linkedAccount", "month", "cost"
           FROM "aws_cost_by_linked_account"
           WHERE "report_run_id" = $1
           ORDER BY "month" ASC, "cost" DESC`,
          [reportRunId]
        );
        const monthsSet = new Set<string>();
        const accMap: Record<string, Record<string, number>> = {};

        records.forEach((r) => {
          monthsSet.add(r.month);
          if (!accMap[r.linkedAccount]) accMap[r.linkedAccount] = {};
          accMap[r.linkedAccount][r.month] = Number(r.cost);
        });

        const sortedMonths = Array.from(monthsSet).sort();
        const wide = Object.keys(accMap).map((acc) => {
          const row: Record<string, any> = { 'Linked Account': acc };
          sortedMonths.forEach((m) => {
            row[m] = accMap[acc][m] || 0;
          });
          return row;
        });
        return res.json(wide);
      }

      case 'cost_by_linked_account': {
        const records = run.currentMonth
          ? await query<{ linkedAccount: string; cost: number }>(
              `SELECT "linked_account" AS "linkedAccount", "cost"
               FROM "aws_cost_by_linked_account"
               WHERE "report_run_id" = $1 AND "month" = $2
               ORDER BY "cost" DESC`,
              [reportRunId, run.currentMonth]
            )
          : await query<{ linkedAccount: string; cost: number }>(
              `SELECT "linked_account" AS "linkedAccount", "cost"
               FROM "aws_cost_by_linked_account"
               WHERE "report_run_id" = $1
               ORDER BY "cost" DESC`,
              [reportRunId]
            );
        const mapped = records.map((r) => ({
          'Linked Account': r.linkedAccount,
          Cost: Number(r.cost),
        }));
        return res.json(mapped);
      }

      case 'account_cost_variance': {
        const records = await query<{
          linkedAccount: string;
          prevMonthCost: number;
          currMonthCost: number;
          difference: number;
          percentageChange: number;
        }>(
          `SELECT "linked_account" AS "linkedAccount", "prev_month_cost" AS "prevMonthCost",
                  "curr_month_cost" AS "currMonthCost", "difference", "percentage_change" AS "percentageChange"
           FROM "aws_account_cost_variance"
           WHERE "report_run_id" = $1
           ORDER BY "id" ASC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          'Linked Account': r.linkedAccount,
          'Prev Month Cost': Number(r.prevMonthCost),
          'Curr Month Cost': Number(r.currMonthCost),
          Difference: Number(r.difference),
          'Percentage Change': Number(r.percentageChange),
        }));
        return res.json(mapped);
      }

      case 'pareto_analysis':
      case 'cost_concentration_pareto': {
        const records = await query<{
          month: string;
          rank: number;
          service: string;
          cost: number;
          cumulativeCost: number;
          cumulativePercent: number;
          paretoClass: string;
        }>(
          `SELECT "month", "rank", "service", "cost", "cumulative_cost" AS "cumulativeCost",
                  "cumulative_percent" AS "cumulativePercent", "pareto_class" AS "paretoClass"
           FROM "aws_pareto_analysis"
           WHERE "report_run_id" = $1
           ORDER BY "id" ASC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          Rank: r.rank,
          Service: r.service,
          'Total Spend': Number(r.cost),
          Cost: Number(r.cost),
          'Cumulative Spend': Number(r.cumulativeCost),
          'Cumulative %': Number(r.cumulativePercent),
          'Pareto Class': r.paretoClass,
          Category: r.paretoClass,
        }));
        return res.json(mapped);
      }

      case 'anomaly_flags': {
        const records = await query<{
          month: string;
          totalCost: number;
          rollingAvg: number | null;
          rollingStd: number | null;
          anomalyFlag: string;
          isAnomaly: boolean;
        }>(
          `SELECT "month", "total_cost" AS "totalCost", "rolling_avg" AS "rollingAvg",
                  "rolling_std" AS "rollingStd", "anomaly_flag" AS "anomalyFlag", "is_anomaly" AS "isAnomaly"
           FROM "aws_anomaly_flags"
           WHERE "report_run_id" = $1
           ORDER BY "id" ASC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          'Total Cost': Number(r.totalCost),
          'Rolling Avg': r.rollingAvg !== null ? Number(r.rollingAvg) : null,
          'Rolling Std': r.rollingStd !== null ? Number(r.rollingStd) : null,
          'Anomaly Flag': r.anomalyFlag,
          'Is Anomaly': r.isAnomaly,
        }));
        return res.json(mapped);
      }

      case 'recurring_vs_onetime': {
        const records = await query<{
          service: string;
          activeMonths: number;
          totalMonthsInRun: number;
          activePercent: number;
          totalCostOverPeriod: number;
          classification: string;
        }>(
          `SELECT "service", "active_months" AS "activeMonths", "total_months_in_run" AS "totalMonthsInRun",
                  "active_percent" AS "activePercent", "total_cost_over_period" AS "totalCostOverPeriod",
                  "classification"
           FROM "aws_recurring_vs_onetime"
           WHERE "report_run_id" = $1
           ORDER BY "id" ASC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Service: r.service,
          'Total Cost': Number(r.totalCostOverPeriod),
          'Active Months': r.activeMonths,
          'Months Active': r.activeMonths,
          'Months in Scope': r.totalMonthsInRun,
          'Total Months': r.totalMonthsInRun,
          'Presence %': Number(r.activePercent),
          Classification: r.classification,
        }));
        return res.json(mapped);
      }

      case 'new_services_flag': {
        const records = await query<{
          service: string;
          costInLatestMonth: number;
          firstSeenMonth: string;
          note: string | null;
        }>(
          `SELECT "service", "cost_in_latest_month" AS "costInLatestMonth",
                  "first_seen_month" AS "firstSeenMonth", "note"
           FROM "aws_new_services_flag"
           WHERE "report_run_id" = $1
           ORDER BY "id" ASC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.firstSeenMonth,
          Service: r.service,
          Cost: Number(r.costInLatestMonth),
          'Flag Type': r.note || 'New service',
        }));
        return res.json(mapped);
      }

      case 'category_monthly_costs': {
        const records = await query<{ month: string; category: string; cost: number; sharePercent: number }>(
          `SELECT "month", "category", "cost", "share_percent" AS "sharePercent"
           FROM "aws_category_monthly_costs"
           WHERE "report_run_id" = $1
           ORDER BY "month" ASC, "id" ASC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.month,
          Category: r.category,
          Cost: Number(r.cost),
          'Share %': Number(r.sharePercent),
        }));
        return res.json(mapped);
      }

      case 'forecast_simple':
      case 'forecast_next_month': {
        const records = await query<{ forecastMonth: string; projectedCost: number; method: string }>(
          `SELECT "forecast_month" AS "forecastMonth", "projected_cost" AS "projectedCost", "method"
           FROM "aws_forecast"
           WHERE "report_run_id" = $1
           ORDER BY "id" ASC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Month: r.forecastMonth,
          'Actual Cost': '',
          'Forecasted Cost': Number(r.projectedCost),
          Method: r.method || '',
        }));
        return res.json(mapped);
      }

      case 'service_volatility':
      case 'cost_volatility': {
        const records = await query<{
          service: string;
          mean: number;
          stdDev: number;
          coefficientOfVariationPercent: number;
        }>(
          `SELECT "service", "mean", "std_dev" AS "stdDev",
                  "coefficient_of_variation_percent" AS "coefficientOfVariationPercent"
           FROM "aws_service_volatility"
           WHERE "report_run_id" = $1
           ORDER BY "id" ASC`,
          [reportRunId]
        );
        const mapped = records.map((r) => ({
          Service: r.service,
          Mean: Number(r.mean),
          'Std Dev': Number(r.stdDev),
          'Coeff of Variation': Number(r.coefficientOfVariationPercent),
        }));
        return res.json(mapped);
      }

      case 'budgets_overview': {
        const [records, linkedAccounts] = await Promise.all([
          query<{
            budgetName: string;
            limitAmount: number;
            currentUsed: number;
            forecastedSpend: number;
            currentVsBudgetPercent: number;
            thresholdStatus: string;
            healthStatus: string;
          }>(
            `SELECT "budget_name" AS "budgetName", "limit_amount" AS "limitAmount",
                    "current_used" AS "currentUsed", "forecasted_spend" AS "forecastedSpend",
                    "current_vs_budget_percent" AS "currentVsBudgetPercent",
                    "threshold_status" AS "thresholdStatus", "health_status" AS "healthStatus"
             FROM "aws_budgets_overview"
             WHERE "report_run_id" = $1
             ORDER BY "id" ASC`,
            [reportRunId]
          ),
          query<{ linkedAccountId: string; name: string | null }>(
            `SELECT "linked_account_id" AS "linkedAccountId", "name"
             FROM "aws_linked_accounts"
             WHERE "account_id" = $1`,
            [accountContext.account.id]
          ),
        ]);

        const metaTokens = new Set([
          'csa', 'dap', 'gbl', 'ind', 'us', 'uk', 'eu', 'apac', 'bfs', 'ins', 'tvl', 'oth',
          'prod', 'prd', 'dev', 'uat', 'poc', 'np', 'nonprod', 'test', 'qa', 'stg', 'dr', 'aws',
          'cof', 'practice',
        ]);
        const normalize = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const getTokens = (s: string) =>
          String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 0);
        const getCore = (s: string) => {
          const tokens = getTokens(s);
          const core = tokens.filter((t) => !metaTokens.has(t));
          return (core.length > 0 ? core : tokens).join('');
        };

        const matchAccount = (budgetName: string) => {
          const bNameNorm = normalize(budgetName);
          const bTokens = getTokens(budgetName);
          const bSorted = [...bTokens].sort().join('|');
          const bCore = getCore(budgetName);

          let matched = linkedAccounts.find((la) => {
            const accNorm = normalize(la.name || '');
            const accTokens = getTokens(la.name || '');
            return (
              (accNorm.length > 0 &&
                (accNorm === bNameNorm ||
                  accNorm.includes(bNameNorm) ||
                  bNameNorm.includes(accNorm) ||
                  bNameNorm.includes(la.linkedAccountId))) ||
              (accTokens.length > 0 && [...accTokens].sort().join('|') === bSorted)
            );
          });

          if (!matched && bCore.length >= 3) {
            const candidates = linkedAccounts.filter((la) => {
              const aCore = getCore(la.name || '');
              return (
                aCore.length >= 3 &&
                (aCore === bCore ||
                  (aCore.length >= 4 && bCore.length >= 4 && (aCore.includes(bCore) || bCore.includes(aCore))))
              );
            });
            if (candidates.length > 0) {
              matched = candidates.sort((a, b) => {
                const aShared = bTokens.filter((t) => getTokens(a.name || '').includes(t)).length;
                const bShared = bTokens.filter((t) => getTokens(b.name || '').includes(t)).length;
                return bShared - aShared;
              })[0];
            }
          }
          return matched;
        };

        const latestMonth = run.currentMonth || '';
        if (targetMonth && targetMonth.match(/^\d{4}-\d{2}$/) && targetMonth !== latestMonth) {
          const [targetMonthCosts, latestMonthCosts, monthlyTotals] = await Promise.all([
            query<{ linkedAccount: string; cost: number }>(
              `SELECT "linked_account" AS "linkedAccount", "cost"
               FROM "aws_cost_by_linked_account"
               WHERE "report_run_id" = $1 AND "month" = $2`,
              [reportRunId, targetMonth]
            ),
            latestMonth
              ? query<{ linkedAccount: string; cost: number }>(
                  `SELECT "linked_account" AS "linkedAccount", "cost"
                   FROM "aws_cost_by_linked_account"
                   WHERE "report_run_id" = $1 AND "month" = $2`,
                  [reportRunId, latestMonth]
                )
              : Promise.resolve([]),
            query<{ month: string; totalCost: number }>(
              `SELECT "month", "total_cost" AS "totalCost"
               FROM "aws_monthly_totals"
               WHERE "report_run_id" = $1`,
              [reportRunId]
            ),
          ]);

          const targetCostByAccount = new Map<string, number>();
          for (const c of targetMonthCosts) {
            targetCostByAccount.set(c.linkedAccount, Number(c.cost));
          }

          const latestCostByAccount = new Map<string, number>();
          for (const c of latestMonthCosts) {
            latestCostByAccount.set(c.linkedAccount, Number(c.cost));
          }

          const targetTotalRec = monthlyTotals.find((m) => m.month === targetMonth);
          const latestTotalRec = monthlyTotals.find((m) => m.month === latestMonth);
          const targetTotal = targetTotalRec ? Number(targetTotalRec.totalCost) : 0;
          const latestTotal = latestTotalRec ? Number(latestTotalRec.totalCost) : 0;
          const orgMonthRatio = latestTotal > 0 ? targetTotal / latestTotal : 1;

          const mappedForMonth = records.map((r) => {
            const latestBudgetUsed = Number(r.currentUsed);
            const limit = Number(r.limitAmount);
            let matchedAcc = matchAccount(r.budgetName);

            // Fallback: match by exact latest-month spend if > 0
            if (!matchedAcc && latestBudgetUsed > 0) {
              for (const [accId, latestAccCost] of latestCostByAccount.entries()) {
                if (Math.abs(latestAccCost - latestBudgetUsed) < 0.05) {
                  matchedAcc =
                    linkedAccounts.find((la) => la.linkedAccountId === accId) ||
                    ({ linkedAccountId: accId, name: accId } as any);
                  break;
                }
              }
            }

            let used = 0;
            if (matchedAcc) {
              used =
                targetCostByAccount.get(matchedAcc.linkedAccountId) ??
                targetCostByAccount.get(matchedAcc.name ?? '') ??
                0;
            } else {
              // Fallback for shared/group budgets: scale by the month's org spend ratio
              used = Number((latestBudgetUsed * orgMonthRatio).toFixed(2));
            }

            used = Number(used.toFixed(2));
            const pct = limit > 0 ? Number(((used / limit) * 100).toFixed(1)) : 0;
            const isExceeded = pct >= 100;
            const thresholdStatus = isExceeded ? 'Exceeded (1)' : pct >= 80 ? 'Warning' : 'OK';
            const healthStatus = isExceeded ? 'Alert' : 'Healthy';

            return {
              'Budget Name': r.budgetName,
              'Account ID': matchedAcc?.linkedAccountId || '',
              'Linked Account': matchedAcc?.name || r.budgetName,
              'Budget Limit': limit,
              'Limit': limit,
              'Current Spend': used,
              'Current Used': used,
              'Forecasted Spend': Number(used.toFixed(2)),
              'Current vs Budget %': pct,
              'Threshold Status': thresholdStatus,
              'Health Status': healthStatus,
            };
          });

          mappedForMonth.sort((a, b) => b['Current Used'] - a['Current Used'] || b.Limit - a.Limit);
          return res.json(mappedForMonth);
        }

        const mapped = records
          .map((r) => {
            const matchedAcc = matchAccount(r.budgetName);
            return {
              'Budget Name': r.budgetName,
              'Account ID': matchedAcc?.linkedAccountId || '',
              'Linked Account': matchedAcc?.name || r.budgetName,
              'Budget Limit': Number(r.limitAmount),
              'Limit': Number(r.limitAmount),
              'Current Spend': Number(r.currentUsed),
              'Current Used': Number(r.currentUsed),
              'Forecasted Spend': r.forecastedSpend !== null ? Number(r.forecastedSpend) : '',
              'Current vs Budget %': Number(r.currentVsBudgetPercent),
              'Threshold Status': r.thresholdStatus,
              'Health Status': r.healthStatus,
            };
          })
          .sort((a, b) => b['Current Used'] - a['Current Used'] || b.Limit - a.Limit);
        return res.json(mapped);
      }

      case 'unbudgeted_accounts': {
        const records = await query<{
          accountName: string;
          awsAccountId: string;
          status: string;
          currentMonthSpend: number;
          previousMonthSpend: number;
          momChangePercent: number;
          topCostDriver: string | null;
        }>(
          `SELECT "account_name" AS "accountName", "aws_account_id" AS "awsAccountId", "status",
                  "current_month_spend" AS "currentMonthSpend", "previous_month_spend" AS "previousMonthSpend",
                  "mom_change_percent" AS "momChangePercent", "top_cost_driver" AS "topCostDriver"
           FROM "aws_unbudgeted_accounts"
           WHERE "report_run_id" = $1
           ORDER BY "id" ASC`,
          [reportRunId]
        );

        if (targetMonth && targetMonth.match(/^\d{4}-\d{2}$/)) {
          const [yearStr, monthStr] = targetMonth.split('-');
          const year = parseInt(yearStr, 10);
          const month = parseInt(monthStr, 10);
          const prevDate = new Date(Date.UTC(year, month - 2, 1));
          const prevMonthStr = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;

          const accountCosts = await query<{ linkedAccount: string; month: string; cost: number }>(
            `SELECT "linked_account" AS "linkedAccount", "month", "cost"
             FROM "aws_cost_by_linked_account"
             WHERE "report_run_id" = $1 AND "month" = ANY($2)`,
            [reportRunId, [targetMonth, prevMonthStr]]
          );

          const costMap: Record<string, { current: number; previous: number }> = {};
          accountCosts.forEach((ac) => {
            if (!costMap[ac.linkedAccount]) costMap[ac.linkedAccount] = { current: 0, previous: 0 };
            if (ac.month === targetMonth) {
              costMap[ac.linkedAccount].current = Number(ac.cost);
            } else if (ac.month === prevMonthStr) {
              costMap[ac.linkedAccount].previous = Number(ac.cost);
            }
          });

          const mapped = records
            .map((r) => {
              const costs = costMap[r.awsAccountId] || { current: 0, previous: 0 };
              const currentSpend = costs.current;
              const prevSpend = costs.previous;
              const diff = currentSpend - prevSpend;
              const momChange = prevSpend > 0 ? Number(((diff / prevSpend) * 100).toFixed(1)) : 0;

              return {
                'Account Name': r.accountName,
                'Account ID': r.awsAccountId,
                Status: r.status,
                'Current Month Spend': currentSpend,
                'Previous Month Spend': prevSpend,
                'MoM Change %': momChange,
                'Top Cost Driver': r.topCostDriver || 'Cloud Services',
              };
            })
            .sort((a, b) => b['Current Month Spend'] - a['Current Month Spend']);

          return res.json(mapped);
        }

        const mapped = records.map((r) => ({
          'Account Name': r.accountName,
          'Account ID': r.awsAccountId,
          Status: r.status,
          'Current Month Spend': Number(r.currentMonthSpend),
          'Previous Month Spend': Number(r.previousMonthSpend),
          'MoM Change %': Number(r.momChangePercent),
          'Top Cost Driver': r.topCostDriver || '',
        }));
        return res.json(mapped);
      }

      case 'governance_summary': {
        const [record, linkedAccs, orgMetaMap, budgetsOverview, allAccountCosts] = await Promise.all([
          queryOne<{
            selectedMonth: string;
            totalAccounts: number;
            activeAccounts: number;
            suspendedAccounts: number;
            accountsWithBudget: number;
            accountsWithNoBudget: number;
            budgetCoveragePct: number;
            activeSpendTotal: number;
            spendUnderBudget: number;
            spendWithNoBudget: number;
            shareSpendUncoveredPct: number;
            sumBudgetLimits: number;
            suspendedAccountsChargingCount: number;
            suspendedAccountsSpendTotal: number;
            suspendedPeriodLabel: string | null;
          }>(
            `SELECT "selected_month" AS "selectedMonth", "total_accounts" AS "totalAccounts",
                    "active_accounts" AS "activeAccounts", "suspended_accounts" AS "suspendedAccounts",
                    "accounts_with_budget" AS "accountsWithBudget", "accounts_with_no_budget" AS "accountsWithNoBudget",
                    "budget_coverage_pct" AS "budgetCoveragePct", "active_spend_total" AS "activeSpendTotal",
                    "spend_under_budget" AS "spendUnderBudget", "spend_with_no_budget" AS "spendWithNoBudget",
                    "share_spend_uncovered_pct" AS "shareSpendUncoveredPct", "sum_budget_limits" AS "sumBudgetLimits",
                    "suspended_accounts_charging_count" AS "suspendedAccountsChargingCount",
                    "suspended_accounts_spend_total" AS "suspendedAccountsSpendTotal",
                    "suspended_period_label" AS "suspendedPeriodLabel"
             FROM "aws_governance_summary"
             WHERE "report_run_id" = $1
             LIMIT 1`,
            [reportRunId]
          ),
          query<{
            linkedAccountId: string;
            name: string | null;
            status: string | null;
            firstSeenAt: Date | null;
          }>(
            `SELECT "linked_account_id" AS "linkedAccountId", "name", "status", "first_seen_at" AS "firstSeenAt"
             FROM "aws_linked_accounts"
             WHERE "account_id" = $1`,
            [accountContext.account.id]
          ),
          getOrgAccountsMetadata(accountContext.account.configId, accountContext.account.id),
          query<{ budgetName: string; limitAmount: number }>(
            `SELECT "budget_name" AS "budgetName", "limit_amount" AS "limitAmount"
             FROM "aws_budgets_overview"
             WHERE "report_run_id" = $1`,
            [reportRunId]
          ),
          query<{ linkedAccount: string; month: string; cost: number }>(
            `SELECT "linked_account" AS "linkedAccount", "month", "cost"
             FROM "aws_cost_by_linked_account"
             WHERE "report_run_id" = $1`,
            [reportRunId]
          ),
        ]);
        if (!record) return res.json(null);

        // Exclude org-wide aggregate budgets (e.g. org-total-all-accounts) when per-account budgets exist
        const isOrgTotalBudget = (name: string) => /^org[-_\s]?total/i.test(String(name || '').trim());
        const perAccountBudgetSum = budgetsOverview
          .filter((b) => !isOrgTotalBudget(b.budgetName))
          .reduce((sum, b) => sum + Number(b.limitAmount || 0), 0);
        const effectiveSumBudgetLimits =
          perAccountBudgetSum > 0
            ? Number(perAccountBudgetSum.toFixed(2))
            : Number(record.sumBudgetLimits);

        // Build detailed list of suspended accounts that incurred charges in the run window
        const costsByAccountKey = new Map<string, Map<string, number>>();
        for (const c of allAccountCosts) {
          const val = Number(c.cost || 0);
          if (val <= 0) continue;
          if (!costsByAccountKey.has(c.linkedAccount)) {
            costsByAccountKey.set(c.linkedAccount, new Map());
          }
          const mMap = costsByAccountKey.get(c.linkedAccount)!;
          mMap.set(c.month, (mMap.get(c.month) || 0) + val);
        }

        const dirById = new Map(linkedAccs.map((la) => [la.linkedAccountId, la]));
        const suspendedCandidates: Array<{
          linkedAccountId: string;
          accountName: string;
          status: string;
          email?: string | null;
          ownerName?: string | null;
        }> =
          orgMetaMap.size > 0
            ? Array.from(orgMetaMap.values())
                .filter((m) => {
                  const st = String(m.status || '').toUpperCase();
                  return st === 'SUSPENDED' || st === 'PENDING_CLOSURE';
                })
                .map((m) => ({
                  linkedAccountId: m.id,
                  accountName: m.name || dirById.get(m.id)?.name || m.id,
                  status: String(m.status || 'SUSPENDED').toUpperCase(),
                  email: m.email || null,
                  ownerName: m.ownerName || null,
                }))
            : linkedAccs
                .filter((la) => {
                  const st = String(la.status || '').toUpperCase();
                  return st === 'SUSPENDED' || st === 'PENDING_CLOSURE';
                })
                .map((la) => ({
                  linkedAccountId: la.linkedAccountId,
                  accountName: la.name || la.linkedAccountId,
                  status: String(la.status || 'SUSPENDED').toUpperCase(),
                  email: null,
                  ownerName: null,
                }));

        const effectiveMonth =
          targetMonth && targetMonth.match(/^\d{4}-\d{2}$/) ? targetMonth : record.selectedMonth;

        const suspendedChargingAccounts = suspendedCandidates
          .map((cand) => {
            const byMonth =
              costsByAccountKey.get(cand.linkedAccountId) ||
              costsByAccountKey.get(cand.accountName);
            if (!byMonth || byMonth.size === 0) return null;
            const monthlyBreakdown = Array.from(byMonth.entries())
              .map(([month, cost]) => ({ month, cost: Number(cost.toFixed(2)) }))
              .filter((entry) => entry.cost > 0)
              .sort((a, b) => a.month.localeCompare(b.month));
            if (monthlyBreakdown.length === 0) return null;
            const totalSpend = Number(
              monthlyBreakdown.reduce((sum, entry) => sum + entry.cost, 0).toFixed(2)
            );
            const latestMonthSpend = Number((byMonth.get(effectiveMonth) || 0).toFixed(2));
            const lastChargedMonth = monthlyBreakdown[monthlyBreakdown.length - 1].month;
            return {
              linkedAccountId: cand.linkedAccountId,
              accountName: cand.accountName,
              status: cand.status,
              email: cand.email,
              ownerName: cand.ownerName,
              totalSpend,
              latestMonthSpend,
              lastChargedMonth,
              monthlyBreakdown,
            };
          })
          .filter((item): item is NonNullable<typeof item> => item !== null)
          .sort((a, b) => b.totalSpend - a.totalSpend);

        const effectiveSuspendedChargingCount =
          orgMetaMap.size > 0
            ? suspendedChargingAccounts.length
            : record.suspendedAccountsChargingCount;
        const effectiveSuspendedSpendTotal =
          orgMetaMap.size > 0
            ? Number(
                suspendedChargingAccounts
                  .reduce((sum, item) => sum + item.totalSpend, 0)
                  .toFixed(2)
              )
            : Number(record.suspendedAccountsSpendTotal);

        const { weekStart, weekEnd, weekLabel } = getCurrentWeekBounds();
        const minuteBucketCounts = new Map<string, number>();
        for (const la of linkedAccs) {
          if (la.firstSeenAt) {
            const key = la.firstSeenAt.toISOString().slice(0, 16);
            minuteBucketCounts.set(key, (minuteBucketCounts.get(key) || 0) + 1);
          }
        }

        let newAccountsCurrentWeekCount = 0;
        for (const la of linkedAccs) {
          const meta = orgMetaMap.get(la.linkedAccountId);
          let createdIso = meta?.joinedTimestamp || null;
          if (!createdIso && la.firstSeenAt) {
            const key = la.firstSeenAt.toISOString().slice(0, 16);
            if ((minuteBucketCounts.get(key) || 0) <= 3) {
              createdIso = la.firstSeenAt.toISOString();
            }
          }
          if (createdIso) {
            const dt = new Date(createdIso);
            if (!isNaN(dt.getTime()) && dt >= weekStart && dt <= weekEnd) {
              newAccountsCurrentWeekCount++;
            }
          }
        }

        // If targetMonth is provided and different from pipeline run latest month, dynamically compute spend for that month
        if (targetMonth && targetMonth.match(/^\d{4}-\d{2}$/) && targetMonth !== record.selectedMonth) {
          const unbudgetedList = await query<{ awsAccountId: string }>(
            `SELECT "aws_account_id" AS "awsAccountId" FROM "aws_unbudgeted_accounts" WHERE "report_run_id" = $1`,
            [reportRunId]
          );
          const unbudgetedIds = new Set(unbudgetedList.map((u) => u.awsAccountId));

          const monthCosts = await query<{ linkedAccount: string; cost: number }>(
            `SELECT "linked_account" AS "linkedAccount", "cost"
             FROM "aws_cost_by_linked_account"
             WHERE "report_run_id" = $1 AND "month" = $2`,
            [reportRunId, targetMonth]
          );

          let totalActive = 0;
          let underBudget = 0;
          let noBudget = 0;

          for (const c of monthCosts) {
            const cost = Number(c.cost);
            totalActive += cost;
            if (unbudgetedIds.has(c.linkedAccount)) {
              noBudget += cost;
            } else {
              underBudget += cost;
            }
          }

          const shareUncovered = totalActive > 0 ? Number(((noBudget / totalActive) * 100).toFixed(1)) : 0;

          return res.json({
            totalAccounts: record.totalAccounts,
            activeAccounts: record.activeAccounts,
            suspendedAccounts: record.suspendedAccounts,
            accountsWithBudget: record.accountsWithBudget,
            accountsWithNoBudget: record.accountsWithNoBudget,
            budgetCoveragePct: Number(record.budgetCoveragePct),
            selectedMonth: targetMonth,
            activeSpendTotal: Number(totalActive.toFixed(2)),
            spendUnderBudget: Number(underBudget.toFixed(2)),
            spendWithNoBudget: Number(noBudget.toFixed(2)),
            shareSpendUncoveredPct: shareUncovered,
            sumBudgetLimits: effectiveSumBudgetLimits,
            suspendedAccountsChargingCount: effectiveSuspendedChargingCount,
            suspendedAccountsSpendTotal: effectiveSuspendedSpendTotal,
            suspendedPeriodLabel: record.suspendedPeriodLabel,
            suspendedChargingAccounts,
            newAccountsCurrentWeekCount,
            currentWeekLabel: weekLabel,
          });
        }

        return res.json({
          totalAccounts: record.totalAccounts,
          activeAccounts: record.activeAccounts,
          suspendedAccounts: record.suspendedAccounts,
          accountsWithBudget: record.accountsWithBudget,
          accountsWithNoBudget: record.accountsWithNoBudget,
          budgetCoveragePct: Number(record.budgetCoveragePct),
          selectedMonth: record.selectedMonth,
          activeSpendTotal: Number(record.activeSpendTotal),
          spendUnderBudget: Number(record.spendUnderBudget),
          spendWithNoBudget: Number(record.spendWithNoBudget),
          shareSpendUncoveredPct: Number(record.shareSpendUncoveredPct),
          sumBudgetLimits: effectiveSumBudgetLimits,
          suspendedAccountsChargingCount: effectiveSuspendedChargingCount,
          suspendedAccountsSpendTotal: effectiveSuspendedSpendTotal,
          suspendedPeriodLabel: record.suspendedPeriodLabel,
          suspendedChargingAccounts,
          newAccountsCurrentWeekCount,
          currentWeekLabel: weekLabel,
        });
      }

      default:
        return res.status(404).json({ error: `Dataset ${cleanFilename} not found` });
    }
  } catch (err: any) {
    console.error(`Error serving AWS dataset ${req.params.filename}:`, err.message);
    res.status(500).json({ error: 'DB_QUERY_ERROR', message: err.message });
  }
});

// 3. List all linked accounts for a root account
router.get('/linked-accounts', async (req: Request, res: Response) => {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({ error: 'DATABASE_NOT_CONFIGURED' });
    }
    const accountParam = req.query.account || 'account-1';
    const accountContext = await getLatestRunForAccount(accountParam);
    if (!accountContext || !accountContext.run) {
      return res.status(404).json({ error: 'NO_RUN_FOUND', message: 'No AWS report run found in database' });
    }

    const { account, run } = accountContext;
    const reportRunId = run.id;

    const targetMonth = (req.query.month && String(req.query.month).match(/^\d{4}-\d{2}$/))
      ? String(req.query.month).trim()
      : (run.currentMonth || '');

    // Compute previous month string
    let prevMonthStr = '';
    if (targetMonth && targetMonth.match(/^\d{4}-\d{2}$/)) {
      const [yearStr, monthStr] = targetMonth.split('-');
      const year = parseInt(yearStr, 10);
      const month = parseInt(monthStr, 10);
      const prevDate = new Date(Date.UTC(year, month - 2, 1));
      prevMonthStr = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;
    }

    // 1. Fetch all linked accounts in directory & live AWS Organizations metadata
    const [linkedAccounts, orgMetaMap] = await Promise.all([
      query<{
        linkedAccountId: string;
        name: string | null;
        status: string | null;
        firstSeenAt: Date | null;
      }>(
        `SELECT "linked_account_id" AS "linkedAccountId", "name", "status", "first_seen_at" AS "firstSeenAt"
         FROM "aws_linked_accounts"
         WHERE "account_id" = $1
         ORDER BY "name" ASC`,
        [account.id]
      ),
      getOrgAccountsMetadata(account.configId, account.id),
    ]);

    const { weekStart, weekEnd, weekLabel } = getCurrentWeekBounds();
    const minuteBucketCounts = new Map<string, number>();
    for (const la of linkedAccounts) {
      if (la.firstSeenAt) {
        const key = la.firstSeenAt.toISOString().slice(0, 16);
        minuteBucketCounts.set(key, (minuteBucketCounts.get(key) || 0) + 1);
      }
    }

    // 2. Fetch costs for current and previous month
    const monthsToFetch = prevMonthStr ? [targetMonth, prevMonthStr] : [targetMonth];
    const costRecords = await query<{ linkedAccount: string; month: string; cost: number }>(
      `SELECT "linked_account" AS "linkedAccount", "month", "cost"
       FROM "aws_cost_by_linked_account"
       WHERE "report_run_id" = $1 AND "month" = ANY($2)`,
      [reportRunId, monthsToFetch]
    );

    const costMap: Record<string, { current: number; previous: number }> = {};
    costRecords.forEach((c) => {
      if (!costMap[c.linkedAccount]) costMap[c.linkedAccount] = { current: 0, previous: 0 };
      if (c.month === targetMonth) {
        costMap[c.linkedAccount].current = Number(c.cost);
      } else if (c.month === prevMonthStr) {
        costMap[c.linkedAccount].previous = Number(c.cost);
      }
    });

    // 3. Fetch unbudgeted accounts, budgets overview, and governance summary
    const [unbudgetedList, budgetsList, govSummary] = await Promise.all([
      query<{ awsAccountId: string; accountName: string; status: string; topCostDriver: string | null }>(
        `SELECT "aws_account_id" AS "awsAccountId", "account_name" AS "accountName",
                "status", "top_cost_driver" AS "topCostDriver"
         FROM "aws_unbudgeted_accounts"
         WHERE "report_run_id" = $1`,
        [reportRunId]
      ),
      query<{ budgetName: string }>(
        `SELECT "budget_name" AS "budgetName"
         FROM "aws_budgets_overview"
         WHERE "report_run_id" = $1`,
        [reportRunId]
      ),
      queryOne<{ accountsWithBudget: number }>(
        `SELECT "accounts_with_budget" AS "accountsWithBudget"
         FROM "aws_governance_summary"
         WHERE "report_run_id" = $1
         LIMIT 1`,
        [reportRunId]
      ),
    ]);
    const unbudgetedMap = new Map(unbudgetedList.map((u) => [u.awsAccountId, u]));
    const hasAnyOrgBudgets = budgetsList.length > 0 && (govSummary ? govSummary.accountsWithBudget > 0 : true);
    const normalizeStr = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

    // 4. Fetch variances and account requests (for Owner & WBS code mapping)
    const [variances, accountRequests] = await Promise.all([
      query<{
        linkedAccount: string;
        prevMonthCost: number;
        currMonthCost: number;
        difference: number;
        percentageChange: number;
      }>(
        `SELECT "linked_account" AS "linkedAccount", "prev_month_cost" AS "prevMonthCost",
                "curr_month_cost" AS "currMonthCost", "difference", "percentage_change" AS "percentageChange"
         FROM "aws_account_cost_variance"
         WHERE "report_run_id" = $1`,
        [reportRunId]
      ),
      query<{
        projectName: string;
        submitterName: string | null;
        pointOfContact: string;
        accountManager: string;
        wbsCode: string | null;
        costCenter: string | null;
        status: string;
      }>(
        `SELECT "project_name" AS "projectName", "submitter_name" AS "submitterName",
                "point_of_contact" AS "pointOfContact", "account_manager" AS "accountManager",
                "wbs_code" AS "wbsCode", "cost_center" AS "costCenter", "status"
         FROM "account_requests"`
      ).catch(() => []),
    ]);
    const varianceMap = new Map(variances.map((v) => [v.linkedAccount, v]));

    // Index account requests by normalized project name and words for lookup
    const reqByName = new Map<string, any>();
    if (Array.isArray(accountRequests)) {
      for (const r of accountRequests) {
        if (r.projectName) {
          const normP = normalizeStr(r.projectName);
          if (normP) reqByName.set(normP, r);
        }
      }
    }

    // Collect all accounts
    const allAccountIds = new Set<string>();
    linkedAccounts.forEach((la) => allAccountIds.add(la.linkedAccountId));
    Object.keys(costMap).forEach((idOrName) => allAccountIds.add(idOrName));

    const result = Array.from(allAccountIds).map((accId) => {
      const dirInfo = linkedAccounts.find((la) => la.linkedAccountId === accId || la.name === accId);
      const cleanId = dirInfo ? dirInfo.linkedAccountId : accId;
      const orgMeta = orgMetaMap.get(cleanId);
      const name = orgMeta?.name || dirInfo?.name || unbudgetedMap.get(cleanId)?.accountName || cleanId;
      const status = orgMeta?.status || dirInfo?.status || unbudgetedMap.get(cleanId)?.status || 'ACTIVE';

      // Match account request by name if available
      const normAccountName = normalizeStr(name);
      let matchedReq: any = null;
      for (const [key, r] of reqByName.entries()) {
        if (normAccountName === key || normAccountName.includes(key) || key.includes(normAccountName)) {
          matchedReq = r;
          break;
        }
      }

      // Owner name resolution hierarchy: AWS Orgs Tag -> Account Request (submitterName/pointOfContact) -> Email username fallback
      const ownerName =
        orgMeta?.ownerName ||
        matchedReq?.submitterName ||
        matchedReq?.pointOfContact ||
        (orgMeta?.email ? orgMeta.email.split('@')[0].replace(/[._-]/g, ' ') : null);

      // WBS Code resolution hierarchy: AWS Orgs Tag -> Account Request wbsCode -> Cost Center fallback
      const wbsCode =
        orgMeta?.wbsCode ||
        matchedReq?.wbsCode ||
        matchedReq?.costCenter ||
        null;

      let createdAt: string | null = orgMeta?.joinedTimestamp || null;
      if (!createdAt && dirInfo?.firstSeenAt) {
        const key = dirInfo.firstSeenAt.toISOString().slice(0, 16);
        if ((minuteBucketCounts.get(key) || 0) <= 3) {
          createdAt = dirInfo.firstSeenAt.toISOString();
        }
      }

      let isCreatedCurrentWeek = false;
      if (createdAt) {
        const dt = new Date(createdAt);
        if (!isNaN(dt.getTime()) && dt >= weekStart && dt <= weekEnd) {
          isCreatedCurrentWeek = true;
        }
      }

      const costs = costMap[cleanId] || costMap[name] || { current: 0, previous: 0 };
      const currentSpend = costs.current;
      const previousSpend = costs.previous;
      const diff = currentSpend - previousSpend;
      let momChange = previousSpend > 0 ? Number(((diff / previousSpend) * 100).toFixed(1)) : 0;

      const accNorm = normalizeStr(name);
      const matchesBudgetName = budgetsList.some((b) => {
        const bNorm = normalizeStr(b.budgetName);
        return (
          bNorm.includes(cleanId) ||
          (accNorm.length > 0 && (bNorm === accNorm || bNorm.includes(accNorm) || accNorm.includes(bNorm)))
        );
      });

      const isActive = status === 'ACTIVE';
      const hasBudget =
        isActive &&
        hasAnyOrgBudgets &&
        !unbudgetedMap.has(cleanId) &&
        (currentSpend > 0 || previousSpend > 0 || matchesBudgetName);

      const topCostDriver = unbudgetedMap.get(cleanId)?.topCostDriver || 'Cloud Infrastructure';
      const v = varianceMap.get(cleanId) || varianceMap.get(name);

      return {
        linkedAccountId: cleanId,
        accountName: name,
        status,
        selectedMonth: targetMonth,
        currentSpend: Number(currentSpend.toFixed(2)),
        previousSpend: Number(previousSpend.toFixed(2)),
        momChangePercent: momChange,
        hasBudget,
        budgetStatus: !isActive ? 'Closed' : hasBudget ? 'Budgeted' : 'Unbudgeted',
        topCostDriver,
        createdAt,
        joinedMethod: orgMeta?.joinedMethod || null,
        email: orgMeta?.email || null,
        ownerName: ownerName || null,
        wbsCode: wbsCode || null,
        isCreatedCurrentWeek,
        variance: v ? {
          prevMonthCost: Number(v.prevMonthCost),
          currMonthCost: Number(v.currMonthCost),
          difference: Number(v.difference),
          percentageChange: Number(v.percentageChange),
        } : null,
      };
    });

    result.sort((a, b) => b.currentSpend - a.currentSpend);

    const activeResults = result.filter((r) => r.status === 'ACTIVE');
    const newAccountsCurrentWeek = result
      .filter((r) => r.isCreatedCurrentWeek)
      .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
    const newAccountsCurrentWeekSpend = Number(
      newAccountsCurrentWeek.reduce((sum, r) => sum + r.currentSpend, 0).toFixed(2)
    );

    return res.json({
      rootAccount: {
        id: account.configId,
        name: account.name,
        awsAccountId: account.awsAccountId,
      },
      selectedMonth: targetMonth,
      totalLinkedAccounts: result.length,
      activeAccountsCount: activeResults.length,
      suspendedAccountsCount: result.filter((r) => r.status === 'SUSPENDED').length,
      budgetedCount: activeResults.filter((r) => r.hasBudget).length,
      unbudgetedCount: activeResults.filter((r) => !r.hasBudget).length,
      totalSpend: Number(result.reduce((sum, r) => sum + r.currentSpend, 0).toFixed(2)),
      currentWeekStart: weekStart.toISOString(),
      currentWeekEnd: weekEnd.toISOString(),
      currentWeekLabel: weekLabel,
      newAccountsCurrentWeekCount: newAccountsCurrentWeek.length,
      newAccountsCurrentWeekSpend,
      newAccountsCurrentWeek,
      accounts: result,
    });
  } catch (err: any) {
    console.error('Error in /linked-accounts:', err);
    res.status(500).json({ error: 'SERVER_ERROR', message: err.message });
  }
});

// 4. Get 360-degree deep dive details for a single linked account
router.get('/linked-accounts/:linkedAccountId', async (req: Request, res: Response) => {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({ error: 'DATABASE_NOT_CONFIGURED' });
    }
    const { linkedAccountId } = req.params;
    const accountParam = req.query.account || 'account-1';

    const metaTokens = new Set([
      'csa', 'dap', 'gbl', 'ind', 'us', 'uk', 'eu', 'apac', 'bfs', 'ins', 'tvl', 'oth',
      'prod', 'prd', 'dev', 'uat', 'poc', 'np', 'nonprod', 'test', 'qa', 'stg', 'dr', 'aws',
      'cof', 'practice',
    ]);
    const normalize = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const getTokens = (s: string) =>
      String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 0);
    const getCore = (s: string) => {
      const tokens = getTokens(s);
      const core = tokens.filter((t) => !metaTokens.has(t));
      return (core.length > 0 ? core : tokens).join('');
    };

    const targetParam = linkedAccountId.trim();
    const targetNorm = normalize(targetParam);
    const targetTokens = getTokens(targetParam);
    const targetSorted = [...targetTokens].sort().join('|');
    const targetCore = getCore(targetParam);
    const is12Digit = /^\d{12}$/.test(targetParam);

    let initialContext = await getLatestRunForAccount(accountParam);
    const allAwsAccounts = await query<{ id: number; configId: string; name: string; awsAccountId: string | null }>(
      `SELECT "id", "config_id" AS "configId", "name", "aws_account_id" AS "awsAccountId"
       FROM "aws_accounts"
       WHERE "is_active" = true`
    );
    const rawLinkedAccounts = await query<{
      id: number;
      accountId: number;
      linkedAccountId: string;
      name: string | null;
      status: string | null;
      firstSeenAt: Date | null;
      lastSeenAt: Date | null;
      accConfigId: string;
      accName: string;
      accAwsAccountId: string | null;
    }>(
      `SELECT la."id", la."account_id" AS "accountId", la."linked_account_id" AS "linkedAccountId",
              la."name", la."status", la."first_seen_at" AS "firstSeenAt", la."last_seen_at" AS "lastSeenAt",
              a."config_id" AS "accConfigId", a."name" AS "accName", a."aws_account_id" AS "accAwsAccountId"
       FROM "aws_linked_accounts" la
       INNER JOIN "aws_accounts" a ON a."id" = la."account_id"`
    );
    const allLinkedAccounts = rawLinkedAccounts.map((la) => ({
      id: la.id,
      accountId: la.accountId,
      linkedAccountId: la.linkedAccountId,
      name: la.name,
      status: la.status,
      firstSeenAt: la.firstSeenAt,
      lastSeenAt: la.lastSeenAt,
      account: {
        id: la.accountId,
        configId: la.accConfigId,
        name: la.accName,
        awsAccountId: la.accAwsAccountId,
      },
    }));

    // 1. Direct match by 12-digit ID
    let matched = allLinkedAccounts.find((la) => la.linkedAccountId === targetParam);

    // 2. Exact name match (case-insensitive)
    if (!matched) {
      matched = allLinkedAccounts.find((la) => la.name?.toLowerCase().trim() === targetParam.toLowerCase());
    }

    // 3. Direct normalized match
    if (!matched && targetNorm.length > 0) {
      matched = allLinkedAccounts.find((la) => {
        const laNorm = normalize(la.name || '');
        return laNorm.length > 0 && (laNorm === targetNorm || la.linkedAccountId === targetNorm);
      });
    }

    // 4. Tokens sort match (e.g. CSA-Backup-PROD <-> Backup-PROD-CSA)
    if (!matched && targetSorted.length > 0) {
      matched = allLinkedAccounts.find((la) => {
        const laTokens = getTokens(la.name || '');
        return laTokens.length > 0 && [...laTokens].sort().join('|') === targetSorted;
      });
    }

    // 5. Core workload match (e.g. practice-CloudZero-testlab <-> CloudZero Testlab, practice-ai-coe <-> AI CoE, cof-dnacoe <-> DnACOE)
    if (!matched && targetCore.length >= 3) {
      const candidates = allLinkedAccounts.filter((la) => {
        const aCore = getCore(la.name || '');
        return (
          aCore.length >= 3 &&
          (aCore === targetCore ||
            (aCore.length >= 4 && targetCore.length >= 4 && (aCore.includes(targetCore) || targetCore.includes(aCore))))
        );
      });
      if (candidates.length > 0) {
        matched = candidates.sort((a, b) => {
          const aShared = targetTokens.filter((t) => getTokens(a.name || '').includes(t)).length;
          const bShared = targetTokens.filter((t) => getTokens(b.name || '').includes(t)).length;
          return bShared - aShared;
        })[0];
      }
    }

    // 6. Match against budget overview tables
    if (!matched) {
      const allBudgets = await query<{ budgetName: string }>(
        `SELECT "budget_name" AS "budgetName"
         FROM "aws_budgets_overview"
         WHERE "budget_name" = $1 OR "budget_name" ILIKE $2`,
        [targetParam, `%${targetCore.slice(0, 10)}%`]
      );
      for (const b of allBudgets) {
        const bCore = getCore(b.budgetName);
        if (bCore === targetCore || (targetCore.length >= 4 && bCore.includes(targetCore))) {
          const cand = allLinkedAccounts.find((la) => {
            const aCore = getCore(la.name || '');
            return aCore.length >= 3 && (aCore === bCore || aCore.includes(bCore) || bCore.includes(aCore));
          });
          if (cand) {
            matched = cand;
            break;
          }
        }
      }
    }

    // 7. Check AWS Organizations metadata across all configured accounts
    if (!matched) {
      for (const acc of allAwsAccounts) {
        const meta = await getOrgAccountsMetadata(acc.configId);
        for (const [id, m] of meta.entries()) {
          const mNorm = normalize(m.name || '');
          const mCore = getCore(m.name || '');
          if (
            id === targetParam ||
            (mNorm.length > 0 && (mNorm === targetNorm || mCore === targetCore))
          ) {
            matched = {
              id: 0,
              accountId: acc.id,
              linkedAccountId: id,
              name: m.name || id,
              status: m.status || 'ACTIVE',
              email: m.email || null,
              firstSeenAt: m.joinedTimestamp ? new Date(m.joinedTimestamp) : null,
              lastSeenAt: null,
              account: acc,
            } as any;
            break;
          }
        }
        if (matched) break;
      }
    }

    // Auto-switch to matched root account context if detected!
    let accountContext = initialContext;
    if (matched?.account?.configId) {
      const matchedContext = await getLatestRunForAccount(matched.account.configId);
      if (matchedContext && matchedContext.run) {
        accountContext = matchedContext;
      }
    }
    if (!accountContext || !accountContext.run) {
      accountContext = (await getLatestRunForAccount('account-1')) || (await getLatestRunForAccount('account-2'));
    }
    if (!accountContext || !accountContext.run) {
      return res.status(404).json({ error: 'NO_RUN_FOUND' });
    }

    const { account, run } = accountContext;
    const reportRunId = run.id;
    const targetMonth = (req.query.month && String(req.query.month).match(/^\d{4}-\d{2}$/))
      ? String(req.query.month).trim()
      : (run.currentMonth || '');

    const dirInfo = matched || null;
    const accountName = dirInfo?.name || targetParam;
    const cleanAccountId = dirInfo?.linkedAccountId || (is12Digit ? targetParam : targetParam);
    const status = dirInfo?.status || 'ACTIVE';

    // 2. 6-Month Spend History from DB
    const historicalCosts = await query<{ month: string; cost: number }>(
      `SELECT "month", "cost"
       FROM "aws_cost_by_linked_account"
       WHERE "report_run_id" = $1
         AND ("linked_account" = $2 OR "linked_account" = $3)
       ORDER BY "month" ASC`,
      [reportRunId, cleanAccountId, accountName]
    );

    const monthlyTrend = historicalCosts.map((c) => ({
      month: c.month,
      cost: Number(c.cost),
    }));

    // Current & previous month spend
    let currentSpend = 0;
    let previousSpend = 0;
    let prevMonthStr = '';
    if (targetMonth && targetMonth.match(/^\d{4}-\d{2}$/)) {
      const [yearStr, monthStr] = targetMonth.split('-');
      const year = parseInt(yearStr, 10);
      const month = parseInt(monthStr, 10);
      const prevDate = new Date(Date.UTC(year, month - 2, 1));
      prevMonthStr = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;
    }

    const currRec = historicalCosts.find((c) => c.month === targetMonth);
    const prevRec = historicalCosts.find((c) => c.month === prevMonthStr);
    currentSpend = currRec ? Number(currRec.cost) : 0;
    previousSpend = prevRec ? Number(prevRec.cost) : 0;
    const diff = currentSpend - previousSpend;
    let momChange = previousSpend > 0 ? Number(((diff / previousSpend) * 100).toFixed(1)) : 0;

    // 3. Variance & Governance from DB
    const [varianceRec, unbudgetedRec, budgetsList, govSummary] = await Promise.all([
      queryOne<{
        prevMonthCost: number;
        currMonthCost: number;
        difference: number;
        percentageChange: number;
      }>(
        `SELECT "prev_month_cost" AS "prevMonthCost", "curr_month_cost" AS "currMonthCost",
                "difference", "percentage_change" AS "percentageChange"
         FROM "aws_account_cost_variance"
         WHERE "report_run_id" = $1
           AND ("linked_account" = $2 OR "linked_account" = $3)
         LIMIT 1`,
        [reportRunId, cleanAccountId, accountName]
      ),
      queryOne<{ topCostDriver: string | null }>(
        `SELECT "top_cost_driver" AS "topCostDriver"
         FROM "aws_unbudgeted_accounts"
         WHERE "report_run_id" = $1
           AND ("aws_account_id" = $2 OR "account_name" = $3)
         LIMIT 1`,
        [reportRunId, cleanAccountId, accountName]
      ),
      query<{ budgetName: string }>(
        `SELECT "budget_name" AS "budgetName"
         FROM "aws_budgets_overview"
         WHERE "report_run_id" = $1`,
        [reportRunId]
      ),
      queryOne<{ accountsWithBudget: number }>(
        `SELECT "accounts_with_budget" AS "accountsWithBudget"
         FROM "aws_governance_summary"
         WHERE "report_run_id" = $1
         LIMIT 1`,
        [reportRunId]
      ),
    ]);

    const normalizeStr = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const accNorm = normalizeStr(accountName);
    const matchesBudgetName = budgetsList.some((b) => {
      const bNorm = normalizeStr(b.budgetName);
      return (
        bNorm.includes(cleanAccountId) ||
        (accNorm.length > 0 && (bNorm === accNorm || bNorm.includes(accNorm) || accNorm.includes(bNorm)))
      );
    });
    const hasAnyOrgBudgets = budgetsList.length > 0 && (govSummary ? govSummary.accountsWithBudget > 0 : true);
    const isActiveAcc = status === 'ACTIVE';
    const accHasBudget =
      isActiveAcc &&
      hasAnyOrgBudgets &&
      !unbudgetedRec &&
      (currentSpend > 0 || previousSpend > 0 || matchesBudgetName);

    // 4. Live AWS Data (with try/catch fallback)
    let liveAwsData: any = {
      available: false,
    };

    const credentials = getAwsCredentials(account.configId);
    if (credentials && cleanAccountId.match(/^\d{12}$/)) {
      try {
        const ceClient = new CostExplorerClient({
          credentials: {
            accessKeyId: credentials.accessKeyId,
            secretAccessKey: credentials.secretAccessKey,
          },
          region: credentials.region,
        });
        const orgClient = new OrganizationsClient({
          credentials: {
            accessKeyId: credentials.accessKeyId,
            secretAccessKey: credentials.secretAccessKey,
          },
          region: credentials.region,
        });

        const [yearStr, monthStr] = (targetMonth || '2026-09').split('-');
        const year = parseInt(yearStr, 10);
        const month = parseInt(monthStr, 10);
        const prevMonthDate = new Date(Date.UTC(year, month - 2, 1));
        const prevStartStr = `${prevMonthDate.getUTCFullYear()}-${String(prevMonthDate.getUTCMonth() + 1).padStart(2, '0')}-01`;
        const startStr = `${year}-${String(month).padStart(2, '0')}-01`;
        const nextMonthDate = new Date(Date.UTC(year, month, 1));
        const endStr = `${nextMonthDate.getUTCFullYear()}-${String(nextMonthDate.getUTCMonth() + 1).padStart(2, '0')}-01`;

        const [descResult, serviceResult, regionResult, tagsResult] = await Promise.allSettled([
          orgClient.send(new DescribeAccountCommand({ AccountId: cleanAccountId })),
          ceClient.send(new GetCostAndUsageCommand({
            TimePeriod: { Start: prevStartStr, End: endStr },
            Granularity: 'MONTHLY',
            Metrics: ['UnblendedCost'],
            Filter: {
              Dimensions: { Key: 'LINKED_ACCOUNT', Values: [cleanAccountId] },
            },
            GroupBy: [{ Type: 'DIMENSION', Key: 'SERVICE' }],
          })),
          ceClient.send(new GetCostAndUsageCommand({
            TimePeriod: { Start: startStr, End: endStr },
            Granularity: 'MONTHLY',
            Metrics: ['UnblendedCost'],
            Filter: {
              Dimensions: { Key: 'LINKED_ACCOUNT', Values: [cleanAccountId] },
            },
            GroupBy: [{ Type: 'DIMENSION', Key: 'REGION' }],
          })),
          orgClient.send(new ListTagsForResourceCommand({ ResourceId: cleanAccountId })),
        ]);

        let ownerNameFromTags: string | undefined;
        let wbsCodeFromTags: string | undefined;
        let accountTags: Array<{ key: string; value: string }> = [];

        if (tagsResult.status === 'fulfilled' && tagsResult.value.Tags) {
          accountTags = tagsResult.value.Tags.map((t) => ({ key: t.Key || '', value: t.Value || '' }));
          for (const t of tagsResult.value.Tags) {
            const k = (t.Key || '').trim().toLowerCase();
            const v = (t.Value || '').trim();
            if (!v) continue;
            if (!ownerNameFromTags) {
              if (k === 'owner name' || k === 'owner name:' || k === 'owner' || k === 'account owner') {
                ownerNameFromTags = v;
              } else if (k === 'point-of-contact name' || k === 'contact name') {
                ownerNameFromTags = v;
              }
            }
            if (!wbsCodeFromTags) {
              if (k.includes('wbs') || k === 'wbs code' || k === 'wbscode') {
                wbsCodeFromTags = v;
              } else if (k === 'ledgercode' || k.includes('prcode') || k === 'project code' || k === 'costcenter' || k === 'cost center') {
                wbsCodeFromTags = v;
              }
            }
          }
        }

        let orgDetails = null;
        if (descResult.status === 'fulfilled' && descResult.value.Account) {
          const acc = descResult.value.Account;
          orgDetails = {
            name: acc.Name,
            email: acc.Email,
            status: acc.Status,
            arn: acc.Arn,
            joinedMethod: acc.JoinedMethod,
            joinedTimestamp: acc.JoinedTimestamp,
            ownerName: ownerNameFromTags || (acc.Email ? acc.Email.split('@')[0].replace(/[._-]/g, ' ') : undefined),
            wbsCode: wbsCodeFromTags,
            tags: accountTags,
          };
        }

        let services: Array<{ service: string; cost: number; previousCost?: number; momChangePercent?: number; sharePct: number }> = [];
        if (serviceResult.status === 'fulfilled') {
          const rbt = serviceResult.value.ResultsByTime || [];
          const currentGroups = rbt.length > 1 ? (rbt[1]?.Groups || []) : (rbt[0]?.Groups || []);
          const prevGroups = rbt.length > 1 ? (rbt[0]?.Groups || []) : [];

          const prevCostMap = new Map<string, number>();
          prevGroups.forEach((g) => {
            const svcName = g.Keys?.[0] || 'Unknown';
            const cost = parseFloat(g.Metrics?.UnblendedCost?.Amount || '0') || 0;
            prevCostMap.set(svcName, Number(cost.toFixed(2)));
          });

          let totalServCost = 0;
          const mappedServices = currentGroups
            .map((g) => {
              const svcName = g.Keys?.[0] || 'Unknown';
              const cost = parseFloat(g.Metrics?.UnblendedCost?.Amount || '0') || 0;
              totalServCost += cost;
              const prevCost = prevCostMap.get(svcName) || 0;
              const momChange = prevCost > 0
                ? Number((((cost - prevCost) / prevCost) * 100).toFixed(1))
                : (cost > 0 ? 100 : 0);
              return {
                service: svcName,
                cost: Number(cost.toFixed(2)),
                previousCost: prevCost,
                momChangePercent: momChange,
              };
            })
            .filter((s) => s.cost > 0 || (s.previousCost && s.previousCost > 0))
            .sort((a, b) => b.cost - a.cost);

          services = mappedServices.map((s) => ({
            ...s,
            sharePct: totalServCost > 0 ? Number(((s.cost / totalServCost) * 100).toFixed(1)) : 0,
          }));
        }

        let regions: Array<{ region: string; cost: number; sharePct: number }> = [];
        if (regionResult.status === 'fulfilled') {
          const groups = regionResult.value.ResultsByTime?.[0]?.Groups || [];
          let totalRegCost = 0;
          const mappedRegions = groups
            .map((g) => {
              const cost = parseFloat(g.Metrics?.UnblendedCost?.Amount || '0') || 0;
              totalRegCost += cost;
              return { region: g.Keys?.[0] || 'Unknown', cost: Number(cost.toFixed(2)) };
            })
            .filter((r) => r.cost > 0)
            .sort((a, b) => b.cost - a.cost);

          regions = mappedRegions.map((r) => ({
            ...r,
            sharePct: totalRegCost > 0 ? Number(((r.cost / totalRegCost) * 100).toFixed(1)) : 0,
          }));
        }

        liveAwsData = {
          available: true,
          orgDetails,
          services,
          regions,
        };
      } catch (awsErr: any) {
        console.warn(`[Live AWS Query] Error for account ${cleanAccountId}:`, awsErr.message);
        liveAwsData = {
          available: false,
          error: awsErr.message,
        };
      }
    }

    // Live Cost Explorer fallback: if DB cost is 0, pull from live AWS Cost Explorer
    if (currentSpend === 0 && liveAwsData?.services?.length > 0) {
      const liveCurrent = liveAwsData.services.reduce((sum: number, s: any) => sum + (s.cost || 0), 0);
      const livePrev = liveAwsData.services.reduce((sum: number, s: any) => sum + (s.previousCost || 0), 0);
      if (liveCurrent > 0) {
        currentSpend = Number(liveCurrent.toFixed(2));
        previousSpend = Number(livePrev.toFixed(2));
        const diff = currentSpend - previousSpend;
        momChange = previousSpend > 0 ? Number(((diff / previousSpend) * 100).toFixed(1)) : 0;
      }
    }

    if (monthlyTrend.length === 0 && (currentSpend > 0 || previousSpend > 0)) {
      if (previousSpend > 0 && prevMonthStr) {
        monthlyTrend.push({ month: prevMonthStr, cost: previousSpend });
      }
      if (currentSpend > 0 && targetMonth) {
        monthlyTrend.push({ month: targetMonth, cost: currentSpend });
      }
    }

    return res.json({
      account: {
        linkedAccountId: cleanAccountId,
        accountName,
        status,
        rootAccount: {
          id: account.configId,
          name: account.name,
          awsAccountId: account.awsAccountId,
        },
        firstSeenAt: dirInfo?.firstSeenAt,
        lastSeenAt: dirInfo?.lastSeenAt,
      },
      selectedMonth: targetMonth,
      financials: {
        currentMonth: targetMonth,
        currentSpend: Number(currentSpend.toFixed(2)),
        previousSpend: Number(previousSpend.toFixed(2)),
        momChangePercent: momChange,
        historicalMonthlySpend: monthlyTrend,
      },
      variance: varianceRec ? {
        prevMonthCost: Number(varianceRec.prevMonthCost),
        currMonthCost: Number(varianceRec.currMonthCost),
        difference: Number(varianceRec.difference),
        percentageChange: Number(varianceRec.percentageChange),
      } : null,
      governance: {
        hasBudget: accHasBudget,
        status: !isActiveAcc ? 'Closed' : accHasBudget ? 'Budgeted' : 'Unbudgeted',
        topCostDriver: unbudgetedRec?.topCostDriver || (liveAwsData?.services?.[0]?.service) || 'Cloud Infrastructure',
      },
      liveAws: liveAwsData,
    });
  } catch (err: any) {
    console.error('Error in /linked-accounts/:linkedAccountId:', err);
    res.status(500).json({ error: 'SERVER_ERROR', message: err.message });
  }
});

export default router;
