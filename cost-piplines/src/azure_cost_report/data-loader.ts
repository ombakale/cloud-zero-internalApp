import { db, type Queryable } from './db.ts';
import { logger } from './config.ts';
import { UsageTransaction } from './types.ts';

export function normalizeTransaction(record: {
    usageMonth: string;
    effectiveCost: any;
    billedCost: any;
    subscriptionName: string | null;
    subscriptionId: string;
    resourceGroup: string | null;
    service: string;
    chargeType: string | null;
    meterName: string | null;
    meterId: string | null;
    meterCategory: string | null;
    region: string | null;
    pricingModel: string | null;
    resourceName: string | null;
    isCreditEligible: boolean | null;
}): UsageTransaction {
    const rawCost = record.effectiveCost !== null && record.effectiveCost !== undefined
        ? Number(record.effectiveCost)
        : Number(record.billedCost ?? 0);

    const cost = Number.isFinite(rawCost) ? rawCost : 0;
    const creditEligible = record.isCreditEligible === true
        ? 'Yes'
        : record.isCreditEligible === false
            ? 'No'
            : 'Unknown';

    return {
        month: record.usageMonth.trim(),
        cost,
        subscription: (record.subscriptionName || record.subscriptionId || 'Unknown Subscription').trim().slice(0, 255),
        resourceGroup: (record.resourceGroup || 'Unassigned').trim().slice(0, 255),
        consumedService: (record.service || 'Unknown Service').trim().slice(0, 255),
        chargeType: (record.chargeType || 'Unknown').trim().slice(0, 64),
        meter: (record.meterName || record.meterId || 'Unknown Meter').trim().slice(0, 255),
        meterCategory: (record.meterCategory || 'Uncategorized').trim().slice(0, 255),
        location: (record.region || 'Unknown').trim().slice(0, 128),
        pricingModel: (record.pricingModel || 'Unknown').trim().slice(0, 64),
        resourceName: (record.resourceName || 'Unassigned').trim().slice(0, 255),
        creditEligible,
    };
}

export async function loadActiveUsageRecords(runner: Queryable = db): Promise<UsageTransaction[]> {
    logger.info('Querying active usage records from database (azure_usage_records)...');

    const records = await runner.query<{
        usageMonth: string;
        effectiveCost: number | null;
        billedCost: number;
        subscriptionName: string | null;
        subscriptionId: string;
        resourceGroup: string | null;
        service: string;
        chargeType: string | null;
        meterName: string | null;
        meterId: string | null;
        meterCategory: string | null;
        region: string | null;
        pricingModel: string | null;
        resourceName: string | null;
        isCreditEligible: boolean | null;
    }>(`
        SELECT
            u.usage_month AS "usageMonth",
            u.effective_cost AS "effectiveCost",
            u.billed_cost AS "billedCost",
            u.subscription_name AS "subscriptionName",
            u.subscription_id AS "subscriptionId",
            u.resource_group AS "resourceGroup",
            u.service AS "service",
            u.charge_type AS "chargeType",
            u.meter_name AS "meterName",
            u.meter_id AS "meterId",
            u.meter_category AS "meterCategory",
            u.region AS "region",
            u.pricing_model AS "pricingModel",
            u.resource_name AS "resourceName",
            u.is_credit_eligible AS "isCreditEligible"
        FROM azure_usage_records u
        LEFT JOIN azure_ingestion_runs r ON r.id = u.ingestion_run_id
        WHERE u.is_duplicate_of_earlier_row = FALSE
          AND u.is_superseded_by_later_row = FALSE
          AND (u.ingestion_run_id IS NULL OR r.status = 'success')
        ORDER BY u.usage_month ASC
    `);

    if (!records.length) {
        logger.warn('No active usage records found in azure_usage_records.');
        return [];
    }

    const transactions: UsageTransaction[] = new Array(records.length);
    for (let i = 0; i < records.length; i++) {
        transactions[i] = normalizeTransaction(records[i]);
    }

    const months = [...new Set(transactions.map((t) => t.month))].sort();
    logger.info(`Loaded ${transactions.length} active usage record(s) spanning ${months.length} month(s)`, {
        months,
        count: transactions.length,
    });

    return transactions;
}
