import { db, insertMany, type Queryable } from './db.ts';
import {
    ANOMALY_THRESHOLD_PERCENT,
    ANOMALY_ROLLING_MONTHS,
} from './config.ts';
import { CalculatedReports } from './types.ts';

export function computeInsertChunkSize(columnsPerRow: number): number {
    return Math.max(1, Math.floor(60000 / Math.max(1, columnsPerRow)));
}

export function chunk<T>(array: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < array.length; i += size) {
        chunks.push(array.slice(i, i + size));
    }
    return chunks;
}

export async function createReportRun(
    runStamp: string,
    runner: Queryable = db
): Promise<number> {
    const run = await runner.queryOne<{ id: number }>(
        `INSERT INTO azure_report_runs (run_stamp, status, anomaly_threshold_percent, anomaly_rolling_months)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [runStamp, 'started', ANOMALY_THRESHOLD_PERCENT.toFixed(2), ANOMALY_ROLLING_MONTHS]
    );
    if (!run) {
        throw new Error('Failed to create azure_report_runs record');
    }
    return run.id;
}

export async function saveReportData(
    reportRunId: number,
    reports: CalculatedReports,
    runner: Queryable = db
): Promise<Record<string, number>> {
    const summary: Record<string, number> = {};

    // 1. Monthly totals
    summary.monthlyTotals = await insertMany(
        runner,
        'azure_report_monthly_totals',
        ['report_run_id', 'month', 'total_cost'],
        reports.monthlyTotals.map((r) => [reportRunId, r.month, r.totalCost.toFixed(2)])
    );

    // 2. KPIs by month
    summary.kpisByMonth = await insertMany(
        runner,
        'azure_report_kpis_by_month',
        [
            'report_run_id',
            'month',
            'total_cost',
            'top_subscription',
            'top_subscription_cost',
            'top_service',
            'top_service_cost',
            'subscriptions',
            'resource_groups',
        ],
        reports.kpisByMonth.map((r) => [
            reportRunId,
            r.month,
            r.totalCost.toFixed(2),
            r.topSubscription,
            r.topSubscriptionCost !== null ? r.topSubscriptionCost.toFixed(2) : null,
            r.topService,
            r.topServiceCost !== null ? r.topServiceCost.toFixed(2) : null,
            r.subscriptions,
            r.resourceGroups,
        ])
    );

    // 3. By subscription
    summary.bySubscription = await insertMany(
        runner,
        'azure_report_by_subscription',
        ['report_run_id', 'month', 'subscription', 'cost'],
        reports.bySubscription.map((r) => [reportRunId, r.month, r.subscription, r.cost.toFixed(2)])
    );

    // 4. By resource group
    summary.byResourceGroup = await insertMany(
        runner,
        'azure_report_by_resource_group',
        ['report_run_id', 'month', 'resource_group', 'subscription', 'cost'],
        reports.byResourceGroup.map((r) => [reportRunId, r.month, r.resourceGroup, r.subscription, r.cost.toFixed(2)])
    );

    // 5. By service
    summary.byService = await insertMany(
        runner,
        'azure_report_by_service',
        ['report_run_id', 'month', 'consumed_service', 'cost'],
        reports.byService.map((r) => [reportRunId, r.month, r.consumedService, r.cost.toFixed(2)])
    );

    // 6. By charge type
    summary.byChargeType = await insertMany(
        runner,
        'azure_report_by_charge_type',
        ['report_run_id', 'month', 'charge_type', 'cost'],
        reports.byChargeType.map((r) => [reportRunId, r.month, r.chargeType, r.cost.toFixed(2)])
    );

    // 7. By region
    summary.byRegion = await insertMany(
        runner,
        'azure_report_by_region',
        ['report_run_id', 'month', 'region', 'cost'],
        reports.byRegion.map((r) => [reportRunId, r.month, r.region, r.cost.toFixed(2)])
    );

    // 8. By pricing model
    summary.byPricingModel = await insertMany(
        runner,
        'azure_report_by_pricing_model',
        ['report_run_id', 'month', 'pricing_model', 'cost'],
        reports.byPricingModel.map((r) => [reportRunId, r.month, r.pricingModel, r.cost.toFixed(2)])
    );

    // 9. Credit eligibility
    summary.creditEligibility = await insertMany(
        runner,
        'azure_report_credit_eligibility',
        ['report_run_id', 'month', 'credit_eligible', 'cost'],
        reports.creditEligibility.map((r) => [reportRunId, r.month, r.creditEligible, r.cost.toFixed(2)])
    );

    // 10. Top meters
    summary.topMeters = await insertMany(
        runner,
        'azure_report_top_meters',
        ['report_run_id', 'month', 'meter', 'category', 'service', 'resource_group', 'cost'],
        reports.topMeters.map((r) => [reportRunId, r.month, r.meter, r.category, r.service, r.resourceGroup, r.cost.toFixed(2)])
    );

    // 11. MoM change
    summary.momChange = await insertMany(
        runner,
        'azure_report_mom_change',
        ['report_run_id', 'month', 'total_cost', 'previous_month_cost', 'mom_percent_change'],
        reports.momChange.map((r) => [
            reportRunId,
            r.month,
            r.totalCost.toFixed(2),
            r.previousMonthCost !== null ? r.previousMonthCost.toFixed(2) : null,
            r.momPercentChange !== null ? r.momPercentChange.toFixed(2) : null,
        ])
    );

    // 12. Cost concentration Pareto
    summary.costConcentrationPareto = await insertMany(
        runner,
        'azure_report_cost_concentration_pareto',
        ['report_run_id', 'service', 'total_cost', 'percent_of_total', 'cumulative_percent', 'rank'],
        reports.costConcentrationPareto.map((r) => [
            reportRunId,
            r.service,
            r.totalCost.toFixed(2),
            r.percentOfTotal.toFixed(2),
            r.cumulativePercent.toFixed(2),
            r.rank,
        ])
    );

    // 13. Anomaly flags
    summary.anomalyFlags = await insertMany(
        runner,
        'azure_report_anomaly_flags',
        ['report_run_id', 'month', 'total_cost', 'rolling_avg', 'difference_percent', 'threshold_percent', 'is_anomaly'],
        reports.anomalyFlags.map((r) => [
            reportRunId,
            r.month,
            r.totalCost.toFixed(2),
            r.rollingAvg !== null ? r.rollingAvg.toFixed(2) : null,
            r.differencePercent !== null ? r.differencePercent.toFixed(2) : null,
            r.thresholdPercent.toFixed(2),
            r.isAnomaly,
        ])
    );

    // 14. New services by month
    summary.newServicesByMonth = await insertMany(
        runner,
        'azure_report_new_services_by_month',
        ['report_run_id', 'month', 'new_service'],
        reports.newServicesByMonth.map((r) => [reportRunId, r.month, r.newService])
    );

    // 15. Forecast next month
    summary.forecastNextMonth = await insertMany(
        runner,
        'azure_report_forecast_next_month',
        ['report_run_id', 'method', 'forecasted_total_cost'],
        reports.forecastNextMonth.map((r) => [reportRunId, r.method, r.forecastedTotalCost.toFixed(2)])
    );

    // 16. Volatility
    summary.volatility = await insertMany(
        runner,
        'azure_report_volatility',
        ['report_run_id', 'service', 'mean', 'std_dev', 'coefficient_of_variation_percent'],
        reports.volatility.map((r) => [
            reportRunId,
            r.service,
            r.mean.toFixed(2),
            r.stdDev.toFixed(2),
            r.coefficientOfVariationPercent.toFixed(1),
        ])
    );

    // 17. Top resources
    summary.topResources = await insertMany(
        runner,
        'azure_report_top_resources',
        ['report_run_id', 'month', 'resource_name', 'resource_group', 'service', 'cost'],
        reports.topResources.map((r) => [
            reportRunId,
            r.month,
            r.resourceName,
            r.resourceGroup,
            r.service,
            r.cost.toFixed(2),
        ])
    );

    return summary;
}

export async function completeReportRun(
    reportRunId: number,
    meta: {
        durationMs: number;
        rowCount: number;
        months: string[];
        logText?: string;
    },
    runner: Queryable = db
): Promise<void> {
    await runner.execute(
        `UPDATE azure_report_runs
         SET status = $1,
             completed_at = $2,
             duration_ms = $3,
             deduped_row_count = $4,
             months_covered = $5,
             log_text = $6
         WHERE id = $7`,
        [
            'success',
            new Date(),
            meta.durationMs,
            meta.rowCount,
            JSON.stringify(meta.months),
            meta.logText ? meta.logText.slice(0, 100000) : null,
            reportRunId,
        ]
    );
}

export async function failReportRun(
    reportRunId: number,
    error: unknown,
    runner: Queryable = db
): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    await runner.execute(
        `UPDATE azure_report_runs
         SET status = $1,
             completed_at = $2,
             error_message = $3
         WHERE id = $4`,
        ['failed', new Date(), message.slice(0, 1024), reportRunId]
    );
}
