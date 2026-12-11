import {
    db,
    closeDb,
    insertMany,
    type Queryable,
} from '../../server/db.ts';
import {
    INSERT_CONCURRENCY,
    logger,
} from './config';
import { IngestionCounters, NormalizedUsageRecord } from './types';

export function chunk<T>(array: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < array.length; i += size) {
        chunks.push(array.slice(i, i + size));
    }
    return chunks;
}

export async function getLatestSuccessfulExportRunId(
    exportPeriod: string,
    runner: Queryable = db
): Promise<string | null> {
    const run = await runner.queryOne<{ exportRunId: string }>(
        `SELECT export_run_id AS "exportRunId"
         FROM azure_ingestion_runs
         WHERE export_period = $1 AND status = 'success'
         ORDER BY id DESC
         LIMIT 1`,
        [exportPeriod]
    );
    return run?.exportRunId || null;
}

export async function upsertIngestionRun(
    exportPeriod: string,
    exportRunId: string,
    runner: Queryable = db
): Promise<bigint> {
    const run = await runner.queryOne<{ id: number }>(
        `INSERT INTO azure_ingestion_runs (
            export_period, export_run_id, status, error_message,
            rows_parsed, rows_written, duplicates_flagged, supersedes_flagged
         ) VALUES ($1, $2, 'started', NULL, 0, 0, 0, 0)
         ON CONFLICT (export_period, export_run_id) DO UPDATE SET
            status = 'started',
            error_message = NULL,
            rows_parsed = 0,
            rows_written = 0,
            duplicates_flagged = 0,
            supersedes_flagged = 0
         RETURNING id`,
        [exportPeriod, exportRunId]
    );
    if (!run) {
        throw new Error('Failed to upsert azure_ingestion_runs record');
    }

    const runId = Number(run.id);

    // Purge any existing records for this run before writing to guarantee clean idempotency on re-ingest
    while (true) {
        const deleted = await runner.execute(
            `DELETE FROM azure_usage_records
             WHERE id IN (
                 SELECT id FROM azure_usage_records
                 WHERE ingestion_run_id = $1
                 LIMIT 5000
             )`,
            [runId]
        );
        if (deleted === 0) break;
    }

    return BigInt(runId);
}

const USAGE_RECORD_COLUMNS = [
    'stable_row_hash',
    'charge_key_hash',
    'is_duplicate_of_earlier_row',
    'is_superseded_by_later_row',
    'usage_date',
    'usage_month',
    'charge_period_start',
    'charge_period_end',
    'subscription_id',
    'subscription_name',
    'resource_id',
    'resource_id_hash',
    'resource_name',
    'resource_group',
    'service',
    'meter_id',
    'meter_name',
    'meter_category',
    'meter_sub_category',
    'consumed_quantity',
    'consumed_unit',
    'pricing_quantity',
    'pricing_unit',
    'billed_cost',
    'effective_cost',
    'billing_currency',
    'charge_type',
    'charge_class',
    'region',
    'pricing_model',
    'is_credit_eligible',
    'tags',
    'tags_raw',
    'is_excluded_from_alerts',
    'ingestion_run_id',
];

export async function insertRecordBatches(
    records: NormalizedUsageRecord[],
    ingestionRunId: bigint,
    runner: Queryable = db
): Promise<number> {
    if (records.length === 0) return 0;

    const runIdNum = Number(ingestionRunId);
    const batches = chunk(records, 1500);
    let writtenTotal = 0;

    const queue = [...batches];
    const workers = Array.from({ length: Math.min(INSERT_CONCURRENCY, queue.length) }, async () => {
        while (queue.length > 0) {
            const batch = queue.shift();
            if (!batch) break;
            const rows = batch.map((row) => [
                row.stableRowHash,
                row.chargeKeyHash,
                row.isDuplicateOfEarlierRow,
                row.isSupersededByLaterRow,
                row.usageDate,
                row.usageMonth,
                row.chargePeriodStart,
                row.chargePeriodEnd,
                row.subscriptionId,
                row.subscriptionName,
                row.resourceId,
                row.resourceIdHash,
                row.resourceName,
                row.resourceGroup,
                row.service,
                row.meterId,
                row.meterName,
                row.meterCategory,
                row.meterSubCategory,
                row.consumedQuantity,
                row.consumedUnit,
                row.pricingQuantity,
                row.pricingUnit,
                row.billedCost,
                row.effectiveCost,
                row.billingCurrency,
                row.chargeType,
                row.chargeClass,
                row.region,
                row.pricingModel,
                row.isCreditEligible,
                row.tags,
                row.tagsRaw,
                row.isExcludedFromAlerts,
                runIdNum,
            ]);
            writtenTotal += await insertMany(runner, 'azure_usage_records', USAGE_RECORD_COLUMNS, rows);
        }
    });

    await Promise.all(workers);
    return writtenTotal;
}

export async function retireOldRunsForPeriod(
    exportPeriod: string,
    currentRunId: bigint,
    runner: Queryable = db
): Promise<number> {
    const oldRuns = await runner.query<{ id: number }>(
        `SELECT id FROM azure_ingestion_runs
         WHERE export_period = $1 AND id <> $2`,
        [exportPeriod, Number(currentRunId)]
    );

    if (oldRuns.length === 0) return 0;

    const oldRunIds = oldRuns.map((r) => Number(r.id));

    // Delete usage records in safe 5,000-row chunks to prevent transaction log bloat, table locks, and timeouts
    let totalDeleted = 0;
    while (true) {
        const deleted = await runner.execute(
            `DELETE FROM azure_usage_records
             WHERE id IN (
                 SELECT id FROM azure_usage_records
                 WHERE ingestion_run_id = ANY($1::bigint[])
                 LIMIT 5000
             )`,
            [oldRunIds]
        );
        totalDeleted += deleted;
        if (deleted === 0) break;
    }

    logger.info(`Retired old runs for period ${exportPeriod}`, {
        deletedRecords: totalDeleted,
        retiredRunCount: oldRunIds.length,
    });

    return totalDeleted;
}

export async function completeIngestionRun(
    ingestionRunId: bigint,
    counters: IngestionCounters,
    runner: Queryable = db
): Promise<void> {
    await runner.execute(
        `UPDATE azure_ingestion_runs
         SET rows_parsed = $1,
             rows_written = $2,
             duplicates_flagged = $3,
             supersedes_flagged = 0,
             status = 'success'
         WHERE id = $4`,
        [
            counters.rowsParsed,
            counters.rowsWritten,
            counters.duplicatesDropped,
            Number(ingestionRunId),
        ]
    );
}

export async function failIngestionRun(
    ingestionRunId: bigint,
    errorMessage: string,
    runner: Queryable = db
): Promise<void> {
    await runner.execute(
        `UPDATE azure_ingestion_runs
         SET status = 'failed',
             error_message = $1
         WHERE id = $2`,
        [errorMessage.slice(0, 1024), Number(ingestionRunId)]
    );
}

export async function cleanupRetention(
    cutoffDateStr: string,
    runner: Queryable = db
): Promise<number> {
    let totalDeleted = 0;
    while (true) {
        const deleted = await runner.execute(
            `DELETE FROM azure_usage_records
             WHERE id IN (
                 SELECT id FROM azure_usage_records
                 WHERE usage_date < $1::date
                 LIMIT 5000
             )`,
            [cutoffDateStr]
        );
        totalDeleted += deleted;
        if (deleted === 0) break;
    }
    return totalDeleted;
}

export async function disconnectDb(): Promise<void> {
    await closeDb();
}
