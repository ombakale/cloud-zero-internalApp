/**
 * src/aws_db_writer.ts
 *
 * Persists AWS Cost Pipeline runs and analytical datasets directly into PostgreSQL (Supabase).
 */

import { queryOne, execute, withTransaction, insertMany, isDbConfigured } from './server/db.ts';

function safeNum(val: any, fallback = 0): number {
    if (val === null || val === undefined || isNaN(Number(val))) return fallback;
    return Number(val);
}

function safeDecimal(val: any, fallback = 0): string {
    const n = safeNum(val, fallback);
    return n.toFixed(2);
}

export interface AwsAccountConfig {
    id: string;
    name: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    region?: string;
    isPrimary?: boolean;
}

export interface MonthlyDataRecord {
    month: string;
    totalCost: number;
    services: Record<string, number>;
}

export interface LinkedAccountData {
    singleMonthRows?: Array<{ "Linked Account": string; Cost: number }>;
    widePivot?: Record<string, Record<string, number>>;
    fullAccountDetails?: Array<{
        Id: string;
        Name?: string;
        Status?: string;
        Arn?: string;
        Email?: string;
        JoinedMethod?: string;
        JoinedTimestamp?: Date | string;
    }>;
}

export interface SaveAwsReportRunOptions {
    accountConfig: AwsAccountConfig;
    runStamp: string;
    windowStart?: string | Date | null;
    windowEnd?: string | Date | null;
    monthsHistory?: number;
    monthlyData: MonthlyDataRecord[];
    serviceCols: string[];
    linkedAccountData?: LinkedAccountData | null;
    budgetsData?: any[];
    unbudgetedAccounts?: any[];
    governanceSummary?: any;
    runLog?: string[];
}

/**
 * Persists an AWS pipeline run into PostgreSQL (Supabase).
 */
export async function saveAwsReportRunToDb({
    accountConfig,
    runStamp,
    windowStart,
    windowEnd,
    monthsHistory,
    monthlyData,
    serviceCols,
    linkedAccountData,
    budgetsData,
    unbudgetedAccounts,
    governanceSummary,
    runLog,
}: SaveAwsReportRunOptions): Promise<number> {
    if (!isDbConfigured()) {
        throw new Error("DATABASE_URL is not set in environment variables.");
    }

    const { id: configId, name, region, isPrimary } = accountConfig;

    // Extract 12-digit AWS account ID if in name
    const match = name.match(/\d{4}-?\d{4}-?\d{4}/) || name.match(/\d{12}/);
    const cleanAccountId = match ? match[0].replace(/[^0-9]/g, "") : null;

    console.log(`[DB Writer] Syncing account "${name}" (${configId}) into PostgreSQL (Supabase)...`);

    // 1. Upsert AwsAccount
    const awsAccount = await queryOne<{ id: number }>(
        `INSERT INTO "aws_accounts" ("config_id", "name", "aws_account_id", "region", "is_primary", "is_active")
         VALUES ($1, $2, $3, $4, $5, true)
         ON CONFLICT ("config_id") DO UPDATE SET
            "name" = EXCLUDED."name",
            "aws_account_id" = EXCLUDED."aws_account_id",
            "region" = EXCLUDED."region",
            "is_primary" = EXCLUDED."is_primary",
            "is_active" = true,
            "updated_at" = CURRENT_TIMESTAMP
         RETURNING "id"`,
        [configId, name, cleanAccountId, region ?? null, !!isPrimary]
    );
    if (!awsAccount) {
        throw new Error(`Failed to upsert aws_accounts for configId=${configId}`);
    }

    const monthsCovered = monthlyData.map((m) => m.month);
    const currentMonth = monthsCovered[monthsCovered.length - 1] || null;

    // Clean up any previous runs for this account so we overwrite and maintain exactly 1 clean set of data
    await execute(`DELETE FROM "aws_report_runs" WHERE "account_id" = $1`, [awsAccount.id]);

    // 2. Create fresh AwsReportRun
    const reportRun = await queryOne<{ id: number; startedAt: Date }>(
        `INSERT INTO "aws_report_runs" (
            "account_id", "run_stamp", "status", "started_at", "window_start", "window_end",
            "months_history", "months_covered", "current_month", "month_count", "service_count",
            "linked_account_count", "budget_count", "anomaly_sigma", "anomaly_rolling_months", "forecast_method"
         ) VALUES ($1, $2, 'started', CURRENT_TIMESTAMP, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         RETURNING "id", "started_at" AS "startedAt"`,
        [
            awsAccount.id,
            runStamp,
            windowStart ? new Date(windowStart) : null,
            windowEnd ? new Date(windowEnd) : null,
            monthsHistory || 6,
            JSON.stringify(monthsCovered),
            currentMonth,
            monthlyData.length,
            serviceCols ? serviceCols.length : 0,
            linkedAccountData?.fullAccountDetails?.length || 0,
            budgetsData ? budgetsData.length : 0,
            2.0,
            3,
            "3-Month Rolling Average",
        ]
    );
    if (!reportRun) {
        throw new Error(`Failed to create aws_report_runs for accountId=${awsAccount.id}`);
    }

    const reportRunId = reportRun.id;

    try {
        await withTransaction(async (tx) => {
            // 3. Upsert linked accounts directory
            if (linkedAccountData?.fullAccountDetails && linkedAccountData.fullAccountDetails.length > 0) {
                for (const la of linkedAccountData.fullAccountDetails) {
                    const joinedDate = la.JoinedTimestamp ? new Date(la.JoinedTimestamp) : undefined;
                    const validJoinedDate = joinedDate && !isNaN(joinedDate.getTime()) ? joinedDate : null;
                    if (validJoinedDate) {
                        await tx.execute(
                            `INSERT INTO "aws_linked_accounts" ("account_id", "linked_account_id", "name", "status", "first_seen_at", "last_seen_at")
                             VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
                             ON CONFLICT ("account_id", "linked_account_id") DO UPDATE SET
                                "name" = EXCLUDED."name",
                                "status" = EXCLUDED."status",
                                "first_seen_at" = EXCLUDED."first_seen_at",
                                "last_seen_at" = CURRENT_TIMESTAMP`,
                            [awsAccount.id, la.Id, la.Name ?? null, la.Status || "ACTIVE", validJoinedDate]
                        );
                    } else {
                        await tx.execute(
                            `INSERT INTO "aws_linked_accounts" ("account_id", "linked_account_id", "name", "status", "last_seen_at")
                             VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)
                             ON CONFLICT ("account_id", "linked_account_id") DO UPDATE SET
                                "name" = EXCLUDED."name",
                                "status" = EXCLUDED."status",
                                "last_seen_at" = CURRENT_TIMESTAMP`,
                            [awsAccount.id, la.Id, la.Name ?? null, la.Status || "ACTIVE"]
                        );
                    }
                }
            }

            // 4. Monthly Totals
            const monthlyTotalRows = monthlyData.map((m, idx) => [
                reportRunId,
                m.month,
                safeDecimal(m.totalCost),
                idx === monthlyData.length - 1,
            ]);
            if (monthlyTotalRows.length > 0) {
                await insertMany(
                    tx,
                    'aws_monthly_totals',
                    ['report_run_id', 'month', 'total_cost', 'is_current_month'],
                    monthlyTotalRows
                );
            }

            // 5. Cost by Service (unpivoted long format)
            const costByServiceRows: any[][] = [];
            for (const m of monthlyData) {
                for (const s of serviceCols) {
                    const cost = m.services[s] || 0;
                    if (cost > 0) {
                        costByServiceRows.push([reportRunId, m.month, s, safeDecimal(cost)]);
                    }
                }
            }
            if (costByServiceRows.length > 0) {
                await insertMany(
                    tx,
                    'aws_cost_by_service',
                    ['report_run_id', 'month', 'service', 'cost'],
                    costByServiceRows
                );
            }

            // 6. Top Services (Current month top 10)
            const latestMonthObj = monthlyData[monthlyData.length - 1];
            if (latestMonthObj) {
                const sortedServices = serviceCols
                    .map((s) => ({ service: s, cost: safeNum(latestMonthObj.services[s]) }))
                    .filter((s) => s.cost > 0)
                    .sort((a, b) => b.cost - a.cost);

                const top10Rows = sortedServices.slice(0, 10).map((s, idx) => [
                    reportRunId,
                    latestMonthObj.month,
                    idx + 1,
                    s.service,
                    safeDecimal(s.cost),
                ]);
                if (top10Rows.length > 0) {
                    await insertMany(
                        tx,
                        'aws_top_services',
                        ['report_run_id', 'month', 'rank', 'service', 'cost'],
                        top10Rows
                    );
                }

                // 7. Pareto Analysis
                const totalCost = latestMonthObj.totalCost || 1;
                let cumCost = 0;
                const paretoRows = sortedServices.map((s, idx) => {
                    cumCost += s.cost;
                    const cumPct = (cumCost / totalCost) * 100;
                    return [
                        reportRunId,
                        latestMonthObj.month,
                        idx + 1,
                        s.service,
                        safeDecimal(s.cost),
                        safeDecimal(cumCost),
                        cumPct.toFixed(2),
                        cumPct <= 80 ? "Top 80%" : "Remaining 20%",
                    ];
                });
                if (paretoRows.length > 0) {
                    await insertMany(
                        tx,
                        'aws_pareto_analysis',
                        ['report_run_id', 'month', 'rank', 'service', 'cost', 'cumulative_cost', 'cumulative_percent', 'pareto_class'],
                        paretoRows
                    );
                }
            }

            // 8. Cost by Linked Account
            if (linkedAccountData?.widePivot) {
                const linkedAccRows: any[][] = [];
                const varianceRows: any[][] = [];
                const months = monthlyData.map((m) => m.month);
                const currM = months[months.length - 1];
                const prevM = months.length > 1 ? months[months.length - 2] : null;

                for (const [accKey, costsByMonth] of Object.entries(linkedAccountData.widePivot)) {
                    for (const [m, cost] of Object.entries(costsByMonth)) {
                        if (cost > 0) {
                            linkedAccRows.push([reportRunId, accKey, m, safeDecimal(cost)]);
                        }
                    }

                    const currCost = safeNum(costsByMonth[currM]);
                    const prevCost = prevM ? safeNum(costsByMonth[prevM]) : 0;
                    const diff = currCost - prevCost;
                    const pctChange = prevCost > 0 ? (diff / prevCost) * 100 : 0;

                    varianceRows.push([
                        reportRunId,
                        accKey,
                        safeDecimal(prevCost),
                        safeDecimal(currCost),
                        safeDecimal(diff),
                        pctChange.toFixed(2),
                    ]);
                }

                if (linkedAccRows.length > 0) {
                    await insertMany(
                        tx,
                        'aws_cost_by_linked_account',
                        ['report_run_id', 'linked_account', 'month', 'cost'],
                        linkedAccRows
                    );
                }
                if (varianceRows.length > 0) {
                    await insertMany(
                        tx,
                        'aws_account_cost_variance',
                        ['report_run_id', 'linked_account', 'prev_month_cost', 'curr_month_cost', 'difference', 'percentage_change'],
                        varianceRows
                    );
                }
            }

            // 9. MoM Change
            const momRows: any[][] = [];
            for (let i = 0; i < monthlyData.length; i++) {
                const curr = monthlyData[i];
                const prev = i > 0 ? monthlyData[i - 1] : null;
                const prevCost = prev ? prev.totalCost : null;
                const diff = prev ? curr.totalCost - prev.totalCost : null;
                const pct = prev && prev.totalCost > 0 ? (diff! / prev.totalCost) * 100 : null;

                momRows.push([
                    reportRunId,
                    curr.month,
                    safeDecimal(curr.totalCost),
                    prevCost !== null ? safeDecimal(prevCost) : null,
                    diff !== null ? safeDecimal(diff) : null,
                    pct !== null ? pct.toFixed(2) : null,
                ]);
            }
            if (momRows.length > 0) {
                await insertMany(
                    tx,
                    'aws_mom_change',
                    ['report_run_id', 'month', 'total_cost', 'previous_month_cost', 'difference', 'mom_percent_change'],
                    momRows
                );
            }

            // 10. Anomaly Flags
            const anomalyRows: any[][] = [];
            for (let i = 0; i < monthlyData.length; i++) {
                const curr = monthlyData[i];
                if (i < 2) {
                    anomalyRows.push([
                        reportRunId,
                        curr.month,
                        safeDecimal(curr.totalCost),
                        null,
                        null,
                        "Normal (insufficient history)",
                        false,
                    ]);
                    continue;
                }
                const prior3 = monthlyData.slice(Math.max(0, i - 3), i).map((m) => m.totalCost);
                const mean = prior3.reduce((a, b) => a + b, 0) / prior3.length;
                const variance = prior3.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / prior3.length;
                const std = Math.sqrt(variance);
                const isHigh = curr.totalCost > mean + 2 * std;
                const isLow = curr.totalCost < mean - 2 * std && curr.totalCost < mean;
                const flag = isHigh ? "HIGH ANOMALY" : isLow ? "LOW ANOMALY" : "Normal";

                anomalyRows.push([
                    reportRunId,
                    curr.month,
                    safeDecimal(curr.totalCost),
                    safeDecimal(mean),
                    safeDecimal(std),
                    flag,
                    isHigh || isLow,
                ]);
            }
            if (anomalyRows.length > 0) {
                await insertMany(
                    tx,
                    'aws_anomaly_flags',
                    ['report_run_id', 'month', 'total_cost', 'rolling_avg', 'rolling_std', 'anomaly_flag', 'is_anomaly'],
                    anomalyRows
                );
            }

            // 11. Recurring vs One-time
            const recurringRows = serviceCols.map((s) => {
                const costs = monthlyData.map((m) => m.services[s] || 0);
                const activeMonths = costs.filter((c) => c > 0).length;
                const totalMonths = monthlyData.length;
                const activePct = totalMonths > 0 ? (activeMonths / totalMonths) * 100 : 0;
                const totalCost = costs.reduce((a, b) => a + b, 0);
                const classification =
                    activePct >= 80 ? "Recurring" : activePct <= 30 ? "One-time / Intermittent" : "Variable";

                return [
                    reportRunId,
                    s,
                    activeMonths,
                    totalMonths,
                    activePct.toFixed(2),
                    safeDecimal(totalCost),
                    classification,
                ];
            });
            if (recurringRows.length > 0) {
                await insertMany(
                    tx,
                    'aws_recurring_vs_onetime',
                    ['report_run_id', 'service', 'active_months', 'total_months_in_run', 'active_percent', 'total_cost_over_period', 'classification'],
                    recurringRows
                );
            }

            // 12. New Services Flag
            const newServiceRows: any[][] = [];
            if (monthlyData.length > 1) {
                const priorServices = new Set<string>();
                for (let i = 0; i < monthlyData.length - 1; i++) {
                    for (const s of serviceCols) {
                        if ((monthlyData[i].services[s] || 0) > 0) priorServices.add(s);
                    }
                }
                const latestMonth = monthlyData[monthlyData.length - 1];
                for (const s of serviceCols) {
                    const cost = latestMonth.services[s] || 0;
                    if (cost > 0 && !priorServices.has(s)) {
                        newServiceRows.push([
                            reportRunId,
                            s,
                            safeDecimal(cost),
                            latestMonth.month,
                            "New service in latest month",
                        ]);
                    }
                }
            }
            if (newServiceRows.length > 0) {
                await insertMany(
                    tx,
                    'aws_new_services_flag',
                    ['report_run_id', 'service', 'cost_in_latest_month', 'first_seen_month', 'note'],
                    newServiceRows
                );
            }

            // 13. Category Costs
            const CATEGORY_RULES: Array<[string, string[]]> = [
                ["AI/ML - Bedrock", ["bedrock", "claude"]],
                ["AI/ML - Other", ["sagemaker", "comprehend", "textract", "polly", "transcribe", "lex", "rekognition"]],
                ["Compute", ["ec2", "lightsail", "app runner", "lambda", "elastic container", "batch"]],
                ["Storage", ["s3", "glacier", "efs", "elastic file system", "backup"]],
                ["Database", ["rds", "relational database", "dynamodb", "documentdb", "elasticache", "redshift"]],
                ["Networking", ["vpc", "route 53", "cloudfront", "elastic load balancing", "direct connect", "data transfer"]],
                ["Security & Governance", ["guardduty", "security hub", "waf", "kms", "key management", "secrets manager", "cognito", "config", "audit manager", "certificate manager", "iam"]],
                ["Monitoring & Logging", ["cloudwatch", "cloudtrail", "x-ray"]],
                ["Serverless/Integration", ["step functions", "sqs", "sns", "eventbridge", "api gateway", "appsync"]],
                ["Analytics", ["athena", "glue", "quicksight", "kinesis", "data pipeline", "opensearch", "managed streaming"]],
                ["Tax", ["tax"]],
                ["Support", ["support"]],
            ];

            function categorizeService(serviceName: string): string {
                const nameLower = serviceName.toLowerCase();
                for (const [category, keywords] of CATEGORY_RULES) {
                    if (keywords.some((kw) => nameLower.includes(kw))) return category;
                }
                return "Other";
            }

            const categoryRows: any[][] = [];
            for (const m of monthlyData) {
                const catTotals: Record<string, number> = {};
                for (const s of serviceCols) {
                    const cost = m.services[s] || 0;
                    if (cost > 0) {
                        const cat = categorizeService(s);
                        catTotals[cat] = (catTotals[cat] || 0) + cost;
                    }
                }
                const mTotal = m.totalCost || 1;
                for (const [cat, cost] of Object.entries(catTotals)) {
                    categoryRows.push([
                        reportRunId,
                        m.month,
                        cat,
                        safeDecimal(cost),
                        ((cost / mTotal) * 100).toFixed(2),
                    ]);
                }
            }
            if (categoryRows.length > 0) {
                await insertMany(
                    tx,
                    'aws_category_monthly_costs',
                    ['report_run_id', 'month', 'category', 'cost', 'share_percent'],
                    categoryRows
                );
            }

            // 14. Forecast
            if (monthlyData.length >= 2) {
                const last3 = monthlyData.slice(-3).map((m) => m.totalCost);
                const avg = last3.reduce((a, b) => a + b, 0) / last3.length;
                const lastM = monthlyData[monthlyData.length - 1].month;
                const [y, mo] = lastM.split("-").map(Number);

                const m1Date = new Date(Date.UTC(y, mo, 1));
                const m2Date = new Date(Date.UTC(y, mo + 1, 1));
                const nextMonth1 = m1Date.toISOString().slice(0, 7);
                const nextMonth2 = m2Date.toISOString().slice(0, 7);

                await insertMany(
                    tx,
                    'aws_forecast',
                    ['report_run_id', 'forecast_month', 'projected_cost', 'method'],
                    [
                        [reportRunId, nextMonth1, safeDecimal(avg), "3-Month Rolling Average"],
                        [reportRunId, nextMonth2, safeDecimal(avg), "3-Month Rolling Average"],
                    ]
                );
            }

            // 15. Service Volatility
            const volatilityRows: any[][] = [];
            for (const s of serviceCols) {
                const costs = monthlyData.map((m) => m.services[s] || 0);
                const mean = costs.reduce((a, b) => a + b, 0) / costs.length;
                if (mean > 0) {
                    const variance = costs.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / costs.length;
                    const std = Math.sqrt(variance);
                    const cv = (std / mean) * 100;
                    volatilityRows.push([
                        reportRunId,
                        s,
                        safeDecimal(mean),
                        safeDecimal(std),
                        cv.toFixed(2),
                    ]);
                }
            }
            if (volatilityRows.length > 0) {
                await insertMany(
                    tx,
                    'aws_service_volatility',
                    ['report_run_id', 'service', 'mean', 'std_dev', 'coefficient_of_variation_percent'],
                    volatilityRows
                );
            }

            // 16. Budgets
            if (budgetsData && budgetsData.length > 0) {
                const budgetRows = budgetsData.map((b: any) => {
                    const bName = b.BudgetName || "Unnamed Budget";
                    const limit = parseFloat(b.BudgetLimit?.Amount) || 0;
                    const used = parseFloat(b.CalculatedSpend?.ActualSpend?.Amount) || 0;
                    const forecast = parseFloat(b.CalculatedSpend?.ForecastedSpend?.Amount) || 0;
                    const pct = limit > 0 ? (used / limit) * 100 : 0;
                    const isExceeded = pct >= 100;
                    const thresholdStatus = isExceeded ? "Exceeded (1)" : pct >= 80 ? "Warning" : "OK";
                    const healthStatus = isExceeded ? "Alert" : "Healthy";

                    return [
                        reportRunId,
                        bName,
                        safeDecimal(limit),
                        safeDecimal(used),
                        safeDecimal(forecast),
                        pct.toFixed(2),
                        thresholdStatus,
                        healthStatus,
                    ];
                });
                await insertMany(
                    tx,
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
                    budgetRows
                );
            }

            // 17. Unbudgeted Accounts
            if (unbudgetedAccounts && unbudgetedAccounts.length > 0) {
                const unbudgetedRows = unbudgetedAccounts.map((acc: any) => [
                    reportRunId,
                    acc["Account Name"] || "Unknown",
                    String(acc["Account ID"] || "").replace(/[^0-9]/g, "").slice(0, 12),
                    acc.Status || "ACTIVE",
                    safeDecimal(acc["Current Month Spend"]),
                    safeDecimal(acc["Previous Month Spend"]),
                    safeNum(acc["MoM Change %"]).toFixed(2),
                    acc["Top Cost Driver"] || "Cloud Services",
                ]);
                await insertMany(
                    tx,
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
                    unbudgetedRows
                );
            }

            // 18. Governance Summary
            if (governanceSummary) {
                await tx.execute(
                    `INSERT INTO "aws_governance_summary" (
                        "report_run_id", "selected_month", "total_accounts", "active_accounts", "suspended_accounts",
                        "accounts_with_budget", "accounts_with_no_budget", "budget_coverage_pct", "active_spend_total",
                        "spend_under_budget", "spend_with_no_budget", "share_spend_uncovered_pct", "sum_budget_limits",
                        "suspended_accounts_charging_count", "suspended_accounts_spend_total", "suspended_period_label"
                     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
                    [
                        reportRunId,
                        governanceSummary.selectedMonth || currentMonth || "",
                        safeNum(governanceSummary.totalAccounts),
                        safeNum(governanceSummary.activeAccounts),
                        safeNum(governanceSummary.suspendedAccounts),
                        safeNum(governanceSummary.accountsWithBudget),
                        safeNum(governanceSummary.accountsWithNoBudget),
                        safeNum(governanceSummary.budgetCoveragePct).toFixed(2),
                        safeDecimal(governanceSummary.activeSpendTotal),
                        safeDecimal(governanceSummary.spendUnderBudget),
                        safeDecimal(governanceSummary.spendWithNoBudget),
                        safeNum(governanceSummary.shareSpendUncoveredPct).toFixed(2),
                        safeDecimal(governanceSummary.sumBudgetLimits),
                        safeNum(governanceSummary.suspendedAccountsChargingCount),
                        safeDecimal(governanceSummary.suspendedAccountsSpendTotal),
                        governanceSummary.suspendedPeriodLabel || "",
                    ]
                );
            }

            // Update Report Run to 'success'
            await tx.execute(
                `UPDATE "aws_report_runs"
                 SET "status" = 'success',
                     "completed_at" = CURRENT_TIMESTAMP,
                     "duration_ms" = $1,
                     "log_text" = $2
                 WHERE "id" = $3`,
                [
                    Date.now() - new Date(reportRun.startedAt).getTime(),
                    Array.isArray(runLog) ? runLog.join("\n") : "",
                    reportRunId,
                ]
            );
        });

        console.log(`[DB Writer] ✅ Successfully saved report run #${reportRunId} to PostgreSQL!`);
        return reportRunId;
    } catch (dbErr: any) {
        console.error(`[DB Writer] ❌ Error saving report run #${reportRunId} to PostgreSQL:`, dbErr);
        await execute(
            `UPDATE "aws_report_runs"
             SET "status" = 'failed',
                 "completed_at" = CURRENT_TIMESTAMP,
                 "error_message" = $1,
                 "log_text" = $2
             WHERE "id" = $3`,
            [
                dbErr.message,
                Array.isArray(runLog) ? runLog.join("\n") : "",
                reportRunId,
            ]
        );
        throw dbErr;
    }
}
