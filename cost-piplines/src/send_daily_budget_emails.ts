/**
 * Daily Multi-Cloud Account Budget Email Dispatcher
 *
 * Usage:
 *   tsx src/send_daily_budget_emails.ts                       # Send daily utilization email to all active budgets
 *   tsx src/send_daily_budget_emails.ts --thresholds          # Only send 50%/75%/100%/OVER_BUDGET threshold alerts
 *   tsx src/send_daily_budget_emails.ts --provider=aws        # Filter: all | aws | azure | gcp
 *   tsx src/send_daily_budget_emails.ts --month=2026-11       # Override billing month (YYYY-MM)
 *   tsx src/send_daily_budget_emails.ts --dry-run             # Evaluate & preview without sending external emails
 */

import { closeDb } from './server/db.ts';
import {
  buildAccountBudgetEmailContent,
  evaluateAndNotifyAllAccountBudgets,
  getEnrichedBudgets,
  markManualEmailSent,
  normalizeEmailList,
  resolveAccountSpecificTopServices,
  sendAccountUsageEmail,
} from './server/services/accountBudgetService.ts';
import { startPipelineRunCapture } from './logging/auditLogger.ts';

const VALID_PROVIDERS = new Set(['all', 'aws', 'azure', 'gcp']);

function readFlagValue(args: string[], prefix: string): string | undefined {
  const inline = args.find((a) => a.startsWith(`${prefix}=`));
  if (inline) return inline.slice(prefix.length + 1).trim();
  const idx = args.indexOf(prefix);
  return idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith('--') ? args[idx + 1].trim() : undefined;
}

function parseCliArgs() {
  const args = process.argv.slice(2);
  const provider = (readFlagValue(args, '--provider') || 'all').toLowerCase();
  if (!VALID_PROVIDERS.has(provider)) {
    throw new Error(`Invalid --provider "${provider}". Expected one of: all, aws, azure, gcp.`);
  }

  const month = readFlagValue(args, '--month');
  if (month && !/^\d{4}-\d{2}$/.test(month)) {
    throw new Error(`Invalid --month "${month}". Expected YYYY-MM format.`);
  }

  return {
    thresholdsOnly: args.includes('--thresholds'),
    dryRun: args.includes('--dry-run') || args.includes('--preview'),
    provider,
    month,
  };
}

async function runThresholdsMode(provider: string, month: string | undefined, dryRun: boolean): Promise<number> {
  const summary = await evaluateAndNotifyAllAccountBudgets({ provider, month, dryRun });
  const ccStr = summary.ccEmails.length > 0 ? summary.ccEmails.join(', ') : 'none';

  if (dryRun) {
    for (const item of summary.evaluations) {
      const budgetLabel = item.budgetName ? ` "${item.budgetName}"` : '';
      const scopePart = item.scopeLabel && item.scopeLabel !== 'Subscription' ? ` [${item.scopeLabel}]` : '';
      const srcTag = item.recipientSources.length > 0 ? item.recipientSources.join('+') : 'none';
      console.log(
        `[DRY-RUN][threshold][${item.budgetSource}] ${item.cloudProvider.toUpperCase()} "${item.accountName}"${budgetLabel}${scopePart} (${item.accountId}): ` +
          `${item.percentUsed.toFixed(1)}% (${item.thresholdCrossed || 'NORMAL'}) | trigger=${item.wouldTrigger} | ` +
          `to=${item.recipients.join(', ') || 'NONE'} (sources=${srcTag}${item.usedFallback ? ', fallback' : ''}) | cc=${ccStr}`
      );
    }
    console.log(
      `[DRY-RUN] Threshold summary: ${summary.evaluatedCount} active, ` +
        `${summary.breachedCount} breached, ${summary.triggeredCount} would trigger.`
    );
    return 0;
  }

  let failed = 0;
  for (const r of summary.results) {
    if (!r.emailResult?.sent && !r.emailResult?.stagedForReview) failed++;
    const budgetLabel = r.budgetName ? ` "${r.budgetName}"` : '';
    const scopePart = r.scopeLabel && r.scopeLabel !== 'Subscription' ? ` [${r.scopeLabel}]` : '';
    const srcTag = r.recipientSources.length > 0 ? r.recipientSources.join('+') : 'none';
    console.log(
      `[threshold][${r.budgetSource}][${summary.deliveryMode}] ${r.cloudProvider.toUpperCase()} "${r.accountName}"${budgetLabel}${scopePart} (${r.thresholdCrossed}): ` +
        `sent=${Boolean(r.emailResult?.sent)} staged=${Boolean(r.emailResult?.stagedForReview)} via=${r.emailResult?.transport || 'none'} | ` +
        `to=${r.recipients.join(', ')} (sources=${srcTag}${r.usedFallback ? ', fallback' : ''}) | cc=${ccStr}`
    );
  }
  console.log(
    `Threshold evaluation finished (${summary.deliveryMode}): ${summary.evaluatedCount} active, ` +
      `${summary.breachedCount} breached, ${summary.triggeredCount} triggered (${summary.sentCount} sent, ${summary.stagedCount} staged, ${summary.failedCount} failed).`
  );
  return failed > 0 ? 1 : 0;
}

async function runDailyInstantMode(provider: string, month: string | undefined, dryRun: boolean): Promise<number> {
  const active = (await getEnrichedBudgets(provider, month)).filter((b) => b.isActive);
  let sentCount = 0;
  let failedCount = 0;

  for (const item of active) {
    const recipients = normalizeEmailList(item.alertEmails?.length ? item.alertEmails : item.alertEmail);
    if (dryRun) {
      const resolved = await resolveAccountSpecificTopServices(item);
      const { subject } = buildAccountBudgetEmailContent(resolved, 'instant');
      console.log(
        `[DRY-RUN][daily] ${item.cloudProvider.toUpperCase()} "${item.accountName}" (${item.accountId}) | ` +
          `${item.currentSpend}/${item.monthlyBudget} ${item.billingCurrency} (${item.percentUsed.toFixed(1)}%) | ` +
          `to=${recipients.join(', ')} | subject="${subject}"`
      );
      continue;
    }

    try {
      const result = await sendAccountUsageEmail(item, 'instant');
      if (result.sent) {
        await markManualEmailSent(item.id);
        sentCount++;
        console.log(
          `[sent] ${item.cloudProvider.toUpperCase()} "${item.accountName}" -> ${result.recipients.join(', ')} (${result.transport})`
        );
      } else {
        failedCount++;
        console.warn(
          `[failed] ${item.cloudProvider.toUpperCase()} "${item.accountName}" -> ${result.recipients.join(', ')}: ${result.error || 'Preview only'}`
        );
      }
    } catch (err: any) {
      failedCount++;
      console.error(`[error] ${item.cloudProvider.toUpperCase()} "${item.accountName}": ${err.message}`);
    }
  }

  if (dryRun) {
    console.log(`[DRY-RUN] Daily summary: ${active.length} active budget(s) would receive usage emails.`);
    return 0;
  }

  console.log(`Daily utilization email summary: ${active.length} active, ${sentCount} sent, ${failedCount} failed.`);
  return failedCount > 0 ? 1 : 0;
}

async function main() {
  const runCapture = startPipelineRunCapture('daily-budget-emails', {
    command: `src/send_daily_budget_emails.ts ${process.argv.slice(2).join(' ')}`.trim(),
  });
  let exitCode = 0;
  let dryRun = false;
  try {
    const parsed = parseCliArgs();
    dryRun = parsed.dryRun;
    const { thresholdsOnly, provider, month } = parsed;
    console.log(
      `[DailyBudgetEmails] Started (${new Date().toISOString()}) | mode=${
        thresholdsOnly ? 'thresholds' : 'daily-instant'
      } | provider=${provider} | month=${month || 'current'} | dryRun=${dryRun}`
    );

    exitCode = thresholdsOnly
      ? await runThresholdsMode(provider, month, dryRun)
      : await runDailyInstantMode(provider, month, dryRun);
  } catch (err: any) {
    console.error('[DailyBudgetEmails] Fatal error:', err?.message || err);
    exitCode = 1;
  } finally {
    runCapture.finish({ exitCode, dryRun });
    await closeDb().catch(() => {});
    process.exit(exitCode);
  }
}

main();
