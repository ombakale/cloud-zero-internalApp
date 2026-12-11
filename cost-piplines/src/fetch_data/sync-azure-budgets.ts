/**
 * src/fetch_data/sync-azure-budgets.ts
 *
 * Rate-limit-safe Azure ARM Budgets synchronizer with permission detection.
 * Fetches management-configured budgets from Azure Consumption API and caches them in SQL Server.
 */

import { DefaultAzureCredential } from '@azure/identity';
import { db, closeDb, type Queryable } from '../azure_cost_report/db.ts';
import { ensureAlertTablesExist } from '../server/db-alert-tables.ts';

const ARM_API_VERSION = '2023-05-01';
const DELAY_BETWEEN_CALLS_MS = 150;
const SYNC_CONCURRENCY = 5;

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseAzureBudgetScope(budgetId?: string | null): {
    scopeType: 'SUBSCRIPTION' | 'RESOURCE_GROUP';
    resourceGroup: string | null;
} {
    const m = String(budgetId || '').match(/\/resourceGroups\/([^/]+)\//i);
    return m
        ? { scopeType: 'RESOURCE_GROUP', resourceGroup: m[1] }
        : { scopeType: 'SUBSCRIPTION', resourceGroup: null };
}

function sentinelBudgetResourceId(subId: string, sentinelName: string): string {
    return `${subId.trim().toLowerCase()}/${sentinelName.toLowerCase()}`.slice(0, 450);
}

async function upsertSentinelBudgetRow(
    runner: Queryable,
    sub: { subscriptionId: string; subscriptionName: string | null },
    budgetName: string,
    status: string,
    errorMessage: string | null
) {
    const budgetResourceId = sentinelBudgetResourceId(sub.subscriptionId, budgetName);
    await runner.execute(
        `INSERT INTO azure_subscription_budgets (
            subscription_id, subscription_name, budget_name, budget_resource_id,
            scope_type, resource_group, category, status, error_message, last_synced_at
         ) VALUES ($1, $2, $3, $4, 'SUBSCRIPTION', NULL, 'Cost', $5, $6, NOW())
         ON CONFLICT (budget_resource_id) DO UPDATE SET
            subscription_name = EXCLUDED.subscription_name,
            budget_name = EXCLUDED.budget_name,
            scope_type = 'SUBSCRIPTION',
            resource_group = NULL,
            category = 'Cost',
            filter_json = NULL,
            amount = NULL,
            azure_current_spend = NULL,
            azure_forecast_spend = NULL,
            status = EXCLUDED.status,
            error_message = EXCLUDED.error_message,
            last_synced_at = NOW()`,
        [sub.subscriptionId, sub.subscriptionName, budgetName, budgetResourceId, status, errorMessage]
    );
    await runner.execute(
        `DELETE FROM azure_subscription_budgets
         WHERE subscription_id = $1 AND budget_resource_id <> $2`,
        [sub.subscriptionId, budgetResourceId]
    );
}

export interface BudgetSyncResult {
    totalSubscriptions: number;
    budgetedCount: number;
    unbudgetedCount: number;
    permissionDeniedCount: number;
    wrongTenantCount: number;
    notFoundCount: number;
    errorCount: number;
}

export async function syncAzureBudgets(options: { dryRun?: boolean } = {}): Promise<BudgetSyncResult> {
    await ensureAlertTablesExist(db);

    const result: BudgetSyncResult = {
        totalSubscriptions: 0,
        budgetedCount: 0,
        unbudgetedCount: 0,
        permissionDeniedCount: 0,
        wrongTenantCount: 0,
        notFoundCount: 0,
        errorCount: 0,
    };

    console.log('[Azure Budget Sync] Starting rate-limit-safe Azure Budgets synchronization...');

    // 1. Fetch active subscriptions from existing FOCUS usage records (preferring non-null names)
    const subRecords = await db.query<{ subscriptionId: string; subscriptionName: string | null }>(`
        SELECT DISTINCT
            u.subscription_id AS "subscriptionId",
            u.subscription_name AS "subscriptionName"
        FROM azure_usage_records u
        LEFT JOIN azure_ingestion_runs r ON r.id = u.ingestion_run_id
        WHERE u.is_duplicate_of_earlier_row = FALSE
          AND u.is_superseded_by_later_row = FALSE
          AND (u.ingestion_run_id IS NULL OR r.status = 'success')
    `);

    const subNameById = new Map<string, string | null>();
    for (const s of subRecords) {
        if (!s.subscriptionId || s.subscriptionId === 'unknown') continue;
        const existing = subNameById.get(s.subscriptionId);
        if (existing === undefined || (!existing && s.subscriptionName)) {
            subNameById.set(s.subscriptionId, s.subscriptionName || null);
        }
    }
    const subscriptions = Array.from(subNameById.entries()).map(([subscriptionId, subscriptionName]) => ({
        subscriptionId,
        subscriptionName,
    }));
    result.totalSubscriptions = subscriptions.length;

    if (subscriptions.length === 0) {
        console.log('[Azure Budget Sync] No active subscriptions found in azure_usage_records.');
        return result;
    }

    console.log(`[Azure Budget Sync] Found ${subscriptions.length} active subscriptions to check.`);

    if (options.dryRun) {
        console.log('[Azure Budget Sync] Dry-run mode enabled; skipping external ARM API calls.');
        return result;
    }

    // 2. Obtain ARM access token using DefaultAzureCredential
    let token: string | null = null;
    try {
        const credential = new DefaultAzureCredential();
        const tokenResponse = await credential.getToken('https://management.azure.com/.default');
        token = tokenResponse.token;
    } catch (err: any) {
        console.warn(`[Azure Budget Sync] Could not acquire Azure token: ${err.message}`);
        console.warn('[Azure Budget Sync] Marking subscriptions as PERMISSION_DENIED due to missing Azure credentials.');
        
        for (const sub of subscriptions) {
            await upsertSentinelBudgetRow(
                db,
                sub,
                '_PERMISSION_DENIED_',
                'PERMISSION_DENIED',
                `Credential authentication failed: ${err.message.slice(0, 500)}`
            );
            result.permissionDeniedCount += 1;
        }
        return result;
    }

    // 3. Query subscriptions with bounded concurrency & 429 retry
    let nextIdx = 0;
    async function worker() {
        while (true) {
            const idx = nextIdx++;
            if (idx >= subscriptions.length) return;
            const sub = subscriptions[idx];
            const cleanSubId = sub.subscriptionId.replace(/^\/?subscriptions\//i, '').trim();
            const url = `https://management.azure.com/subscriptions/${cleanSubId}/providers/Microsoft.Consumption/budgets?api-version=${ARM_API_VERSION}`;

            try {
                let res: Response | null = null;
                let retries = 3;

                while (retries > 0) {
                    res = await fetch(url, {
                        headers: {
                            Authorization: `Bearer ${token}`,
                            'Content-Type': 'application/json',
                        },
                    });

                    if (res.status === 429) {
                        const retryAfter = parseInt(res.headers.get('Retry-After') || '5', 10);
                        console.warn(`[Azure Budget Sync] 429 Throttled on subscription ${sub.subscriptionId}. Waiting ${retryAfter}s...`);
                        await sleep(retryAfter * 1000);
                        retries--;
                        continue;
                    }
                    break;
                }

                if (!res) throw new Error('No HTTP response received');

                if (res.status === 403) {
                    const errBody = await res.text().catch(() => '');
                    console.warn(`[Azure Budget Sync] 🔒 Permission Denied (403) on subscription ${sub.subscriptionId}`);
                    await upsertSentinelBudgetRow(
                        db,
                        sub,
                        '_PERMISSION_DENIED_',
                        'PERMISSION_DENIED',
                        `Azure 403 Forbidden: Caller lacks Cost Management Reader permission. ${errBody.slice(0, 250)}`
                    );
                    result.permissionDeniedCount++;
                    await sleep(DELAY_BETWEEN_CALLS_MS);
                    continue;
                }

                if (res.status === 404) {
                    console.warn(`[Azure Budget Sync] 🕳️ Not Found (404) on subscription ${sub.subscriptionId}`);
                    await upsertSentinelBudgetRow(
                        db,
                        sub,
                        '_NOT_FOUND_',
                        'NOT_FOUND',
                        'Azure 404: Subscription not found (deleted or moved).'
                    );
                    result.notFoundCount++;
                    await sleep(DELAY_BETWEEN_CALLS_MS);
                    continue;
                }

                if (!res.ok) {
                    const errText = await res.text().catch(() => '');
                    if (res.status === 401 && errText.includes('InvalidAuthenticationTokenTenant')) {
                        const tenantMatch = errText.match(/tenants '([^']+)'/i);
                        const expectedTenants = tenantMatch ? ` Expected tenant(s): ${tenantMatch[1].slice(0, 120)}.` : '';
                        console.warn(`[Azure Budget Sync] 🔑 Wrong Tenant (401) on subscription ${sub.subscriptionId}`);
                        await upsertSentinelBudgetRow(
                            db,
                            sub,
                            '_WRONG_TENANT_',
                            'WRONG_TENANT',
                            `Azure 401 Wrong Tenant: Subscription belongs to another Entra tenant.${expectedTenants}`
                        );
                        result.wrongTenantCount++;
                    } else {
                        console.warn(`[Azure Budget Sync] ⚠️ HTTP ${res.status} on subscription ${sub.subscriptionId}: ${errText.slice(0, 150)}`);
                        await upsertSentinelBudgetRow(
                            db,
                            sub,
                            '_ERROR_',
                            'ERROR',
                            `HTTP ${res.status}: ${errText.slice(0, 500)}`
                        );
                        result.errorCount++;
                    }
                    await sleep(DELAY_BETWEEN_CALLS_MS);
                    continue;
                }

                const data = await res.json();
                const budgets = data?.value || [];

                if (budgets.length === 0) {
                    await upsertSentinelBudgetRow(
                        db,
                        sub,
                        '_UNBUDGETED_',
                        'UNBUDGETED',
                        null
                    );
                    result.unbudgetedCount++;
                } else {
                    const existingRows = await db.query<{ budgetResourceId: string; amount: number | null }>(
                        `SELECT budget_resource_id AS "budgetResourceId", amount
                         FROM azure_subscription_budgets
                         WHERE subscription_id = $1`,
                        [sub.subscriptionId]
                    );
                    const existingAmountByResId = new Map<string, number | null>(
                        existingRows.map((row: any) => [
                            String(row.budgetResourceId || '').trim().toLowerCase(),
                            row.amount !== null && row.amount !== undefined ? Number(row.amount) : null,
                        ])
                    );

                    const syncedResourceIds: string[] = [];
                    for (const b of budgets) {
                        const props = b.properties || {};
                        const { scopeType, resourceGroup } = parseAzureBudgetScope(b.id);
                        const budgetResourceId = String(b.id || `${sub.subscriptionId}/${b.name}`)
                            .trim()
                            .toLowerCase()
                            .slice(0, 450);
                        syncedResourceIds.push(budgetResourceId);

                        const category = String(props.category || 'Cost').slice(0, 32);
                        const filterJson =
                            props.filter && Object.keys(props.filter).length > 0
                                ? JSON.stringify(props.filter).slice(0, 2048)
                                : null;
                        const azureCurrentSpend =
                            props.currentSpend?.amount !== undefined && props.currentSpend?.amount !== null
                                ? String(Number(props.currentSpend.amount).toFixed(2))
                                : null;
                        const azureForecastSpend =
                            props.forecastSpend?.amount !== undefined && props.forecastSpend?.amount !== null
                                ? String(Number(props.forecastSpend.amount).toFixed(2))
                                : null;
                        const currency = String(props.currentSpend?.unit || 'INR').slice(0, 16);
                        const notifications = Object.values(props.notifications || {})
                            .map((n: any) => n.threshold)
                            .filter(Boolean);
                        const contactEmails = Array.from(
                            new Set(
                                Object.values(props.notifications || {})
                                    .flatMap((n: any) => n.contactEmails || [])
                                    .map((e: any) => String(e || '').trim().toLowerCase())
                                    .filter(Boolean)
                            )
                        );
                        const newAmount =
                            props.amount !== undefined && props.amount !== null ? Number(props.amount) : null;
                        const prevAmount = existingAmountByResId.get(budgetResourceId);
                        const amountChanged =
                            prevAmount !== undefined &&
                            prevAmount !== null &&
                            newAmount !== null &&
                            Math.abs(prevAmount - newAmount) > 0.01;

                        await db.execute(
                            `INSERT INTO azure_subscription_budgets (
                                subscription_id, subscription_name, budget_name, budget_resource_id,
                                scope_type, resource_group, category, filter_json,
                                amount, azure_current_spend, azure_forecast_spend, currency,
                                time_grain, start_date, end_date, thresholds, contact_emails,
                                status, error_message, last_synced_at
                             ) VALUES (
                                $1, $2, $3, $4,
                                $5, $6, $7, $8,
                                $9, $10, $11, $12,
                                $13, $14, $15, $16, $17,
                                'BUDGETED', NULL, NOW()
                             )
                             ON CONFLICT (budget_resource_id) DO UPDATE SET
                                subscription_id = EXCLUDED.subscription_id,
                                subscription_name = EXCLUDED.subscription_name,
                                budget_name = EXCLUDED.budget_name,
                                scope_type = EXCLUDED.scope_type,
                                resource_group = EXCLUDED.resource_group,
                                category = EXCLUDED.category,
                                filter_json = EXCLUDED.filter_json,
                                amount = EXCLUDED.amount,
                                azure_current_spend = EXCLUDED.azure_current_spend,
                                azure_forecast_spend = EXCLUDED.azure_forecast_spend,
                                currency = EXCLUDED.currency,
                                time_grain = EXCLUDED.time_grain,
                                start_date = EXCLUDED.start_date,
                                end_date = EXCLUDED.end_date,
                                thresholds = EXCLUDED.thresholds,
                                contact_emails = EXCLUDED.contact_emails,
                                status = 'BUDGETED',
                                error_message = NULL,
                                last_notified_threshold = CASE WHEN $18 THEN NULL ELSE azure_subscription_budgets.last_notified_threshold END,
                                last_notified_month = CASE WHEN $18 THEN NULL ELSE azure_subscription_budgets.last_notified_month END,
                                last_notified_at = CASE WHEN $18 THEN NULL ELSE azure_subscription_budgets.last_notified_at END,
                                last_synced_at = NOW()`,
                            [
                                sub.subscriptionId,
                                sub.subscriptionName,
                                b.name,
                                budgetResourceId,
                                scopeType,
                                resourceGroup,
                                category,
                                filterJson,
                                props.amount !== undefined ? String(props.amount) : null,
                                azureCurrentSpend,
                                azureForecastSpend,
                                currency,
                                props.timeGrain || 'Monthly',
                                props.timePeriod?.startDate ? new Date(props.timePeriod.startDate) : null,
                                props.timePeriod?.endDate ? new Date(props.timePeriod.endDate) : null,
                                notifications.length ? JSON.stringify(notifications) : null,
                                contactEmails.length ? JSON.stringify(contactEmails) : null,
                                amountChanged,
                            ]
                        );
                    }
                    await db.execute(
                        `DELETE FROM azure_subscription_budgets
                         WHERE subscription_id = $1 AND NOT (budget_resource_id = ANY($2::text[]))`,
                        [sub.subscriptionId, syncedResourceIds]
                    );
                    result.budgetedCount++;
                    console.log(`[Azure Budget Sync] ✓ Synced ${budgets.length} budget(s) for ${sub.subscriptionName || sub.subscriptionId}`);
                }

                await sleep(DELAY_BETWEEN_CALLS_MS);
            } catch (subErr: any) {
                console.error(`[Azure Budget Sync] Error querying subscription ${sub.subscriptionId}:`, subErr.message);
                result.errorCount++;
            }
        }
    }

    const workerCount = Math.min(SYNC_CONCURRENCY, subscriptions.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    console.log('[Azure Budget Sync] Synchronization completed:', result);
    return result;
}

// Runnable CLI entrypoint
if (process.argv[1]?.endsWith('sync-azure-budgets.ts')) {
    const isDryRun = process.argv.includes('--dry-run');
    syncAzureBudgets({ dryRun: isDryRun })
        .then(() => closeDb())
        .catch((e) => {
            console.error('[Azure Budget Sync] Fatal failure:', e);
            closeDb().finally(() => process.exit(1));
        });
}
