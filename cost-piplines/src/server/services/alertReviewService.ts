import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, isDbConfigured } from '../db.ts';
import { ensureAlertTablesExist } from '../db-alert-tables.ts';
import { parseEmailSources } from './accountOwnershipService.ts';
import { renderHtmlFileToPdf } from '../../utils/htmlToPdf.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../../..');
const REPORTS_DIR = path.join(ROOT_DIR, 'cost-dashboard');

// Graph sendMail caps inline attachments at ~3-4 MB; stay safely under 3 MB.
const MAX_PDF_ATTACHMENT_BYTES = 3 * 1024 * 1024;

export type AlertDeliveryMode = 'review' | 'live';
export type ReviewAlertKind = 'budget_threshold' | 'azure_daily_burst';

export interface StagedReviewAlertInput {
  runDate?: string;
  alertKind: ReviewAlertKind;
  dedupKey: string;
  cloudProvider: string;
  accountId: string;
  accountName: string;
  budgetName?: string | null;
  scopeLabel?: string | null;
  evaluationPeriod: string;
  metricSummary: string;
  subject: string;
  intendedTo: string[];
  intendedCc?: string[];
  recipientSources?: string[];
  usedFallback?: boolean;
  htmlContent: string;
  textContent?: string;
}

export interface StagedReviewAlertRow {
  id: number;
  runDate: string;
  alertKind: ReviewAlertKind;
  dedupKey: string;
  cloudProvider: string;
  accountId: string;
  accountName: string;
  budgetName: string | null;
  scopeLabel: string | null;
  evaluationPeriod: string;
  metricSummary: string;
  subject: string;
  intendedTo: string[];
  intendedCc: string[];
  recipientSources: string[];
  usedFallback: boolean;
  htmlContent: string;
  textContent: string;
  digestSent: boolean;
  createdAt: string;
}

export interface AlertReviewDigestCompileResult {
  runDate: string;
  totalAlerts: number;
  thresholdCount: number;
  burstCount: number;
  htmlPath: string;
  pdfPath: string | null;
  pdfError?: string;
  recipients: string[];
  sent: boolean;
  transport: string;
  previewPath?: string;
  error?: string;
}

export function getAlertDeliveryMode(): AlertDeliveryMode {
  const raw = String(process.env.ALERT_DELIVERY_MODE || '').trim().toLowerCase();
  return raw === 'live' ? 'live' : 'review';
}

export function isAlertReviewMode(): boolean {
  return getAlertDeliveryMode() === 'review';
}

export function getLocalDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function resolveAlertReviewEmails(overrideTo?: string | string[] | null): string[] {
  return parseEmailSources(
    overrideTo ?? (process.env.ALERT_REVIEW_EMAIL || process.env.ALERT_EMAIL_TO || '')
  );
}

function escapeHtml(val: unknown): string {
  return String(val ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function parseListField(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x || '').trim()).filter(Boolean);
  }
  const text = String(raw || '').trim();
  if (!text) return [];
  return text
    .split(/[;,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

export function extractEmbeddableEmailBody(fullHtml: string): string {
  const raw = String(fullHtml || '').trim();
  if (!raw) return '';
  const bodyMatch = raw.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  const inner = bodyMatch ? bodyMatch[1] : raw;
  return inner
    .replace(/<!DOCTYPE[^>]*>/gi, '')
    .replace(/<\/?html[^>]*>/gi, '')
    .replace(/<head[^>]*>[\s\S]*?<\/head>/gi, '')
    .replace(/<\/?body[^>]*>/gi, '')
    .trim();
}

export async function stageAlertForReview(
  input: StagedReviewAlertInput
): Promise<{ staged: boolean; runDate: string; error?: string }> {
  const runDate = input.runDate && /^\d{4}-\d{2}-\d{2}$/.test(input.runDate)
    ? input.runDate
    : getLocalDateKey();

  if (!isDbConfigured()) {
    return { staged: false, runDate, error: 'Database client is unavailable.' };
  }

  try {
    await ensureAlertTablesExist(db);
    const dedupKey = input.dedupKey.slice(0, 255);
    const intendedToStr = parseEmailSources(input.intendedTo).join(', ');
    const intendedCcStr = parseEmailSources(input.intendedCc || []).join(', ') || null;
    const sourcesStr = (input.recipientSources || []).filter(Boolean).join(', ').slice(0, 255) || null;

    await db.execute(
      `DELETE FROM "alert_review_queue"
       WHERE "run_date" = $1
         AND "alert_kind" = $2
         AND "dedup_key" = $3`,
      [runDate, input.alertKind, dedupKey]
    );

    await db.execute(
      `INSERT INTO "alert_review_queue" (
        "run_date",
        "alert_kind",
        "dedup_key",
        "cloud_provider",
        "account_id",
        "account_name",
        "budget_name",
        "scope_label",
        "evaluation_period",
        "metric_summary",
        "subject",
        "intended_to",
        "intended_cc",
        "recipient_sources",
        "used_fallback",
        "html_content",
        "text_content",
        "digest_sent",
        "digest_sent_at"
      )
      VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, FALSE, NULL
      )`,
      [
        runDate,
        input.alertKind,
        dedupKey,
        String(input.cloudProvider || '').toLowerCase().slice(0, 16),
        String(input.accountId || '').slice(0, 128),
        String(input.accountName || '').slice(0, 255),
        input.budgetName ? String(input.budgetName).slice(0, 255) : null,
        input.scopeLabel ? String(input.scopeLabel).slice(0, 255) : null,
        String(input.evaluationPeriod || '').slice(0, 32),
        String(input.metricSummary || '').slice(0, 512),
        String(input.subject || '').slice(0, 512),
        intendedToStr.slice(0, 1024),
        intendedCcStr ? intendedCcStr.slice(0, 1024) : null,
        sourcesStr,
        Boolean(input.usedFallback),
        input.htmlContent,
        input.textContent ?? null,
      ]
    );

    return { staged: true, runDate };
  } catch (err: any) {
    const msg = err?.message || String(err);
    console.warn('[AlertReviewService] Failed staging alert for review:', msg);
    return { staged: false, runDate, error: msg };
  }
}

export async function loadStagedReviewAlerts(options?: {
  runDate?: string;
  includeAlreadySent?: boolean;
}): Promise<StagedReviewAlertRow[]> {
  if (!isDbConfigured()) return [];
  const runDate = options?.runDate || getLocalDateKey();
  await ensureAlertTablesExist(db);

  const rows: any[] = options?.includeAlreadySent
    ? await db.query(
        `SELECT *
         FROM "alert_review_queue"
         WHERE "run_date" = $1
         ORDER BY "alert_kind" ASC, "created_at" ASC, "id" ASC`,
        [runDate]
      )
    : await db.query(
        `SELECT *
         FROM "alert_review_queue"
         WHERE "run_date" = $1
           AND "digest_sent" = FALSE
         ORDER BY "alert_kind" ASC, "created_at" ASC, "id" ASC`,
        [runDate]
      );

  return rows.map((r) => ({
    id: Number(r.id),
    runDate: String(r.run_date || runDate).trim(),
    alertKind: (String(r.alert_kind) === 'azure_daily_burst'
      ? 'azure_daily_burst'
      : 'budget_threshold') as ReviewAlertKind,
    dedupKey: String(r.dedup_key || ''),
    cloudProvider: String(r.cloud_provider || 'azure'),
    accountId: String(r.account_id || ''),
    accountName: String(r.account_name || ''),
    budgetName: r.budget_name ? String(r.budget_name) : null,
    scopeLabel: r.scope_label ? String(r.scope_label) : null,
    evaluationPeriod: String(r.evaluation_period || ''),
    metricSummary: String(r.metric_summary || ''),
    subject: String(r.subject || ''),
    intendedTo: parseEmailSources(r.intended_to),
    intendedCc: parseEmailSources(r.intended_cc),
    recipientSources: parseListField(r.recipient_sources),
    usedFallback: Boolean(r.used_fallback),
    htmlContent: String(r.html_content || ''),
    textContent: String(r.text_content || ''),
    digestSent: Boolean(r.digest_sent),
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : '',
  }));
}

export async function markReviewAlertsDigestSent(ids: number[]): Promise<void> {
  if (!isDbConfigured() || ids.length === 0) return;
  try {
    await ensureAlertTablesExist(db);
    await db.execute(
      `UPDATE "alert_review_queue"
       SET "digest_sent" = TRUE,
           "digest_sent_at" = NOW()
       WHERE "id" = ANY($1::int[])`,
      [ids]
    );
  } catch (err: any) {
    console.warn('[AlertReviewService] Failed marking digest_sent:', err?.message || err);
  }
}

function kindBadgeHtml(kind: ReviewAlertKind): string {
  if (kind === 'azure_daily_burst') {
    return '<span style="display:inline-block;padding:2px 8px;border-radius:999px;background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;font-size:10.5px;font-weight:700;text-transform:uppercase;">Azure Burst</span>';
  }
  return '<span style="display:inline-block;padding:2px 8px;border-radius:999px;background:#fffbeb;color:#b45309;border:1px solid #fde68a;font-size:10.5px;font-weight:700;text-transform:uppercase;">Threshold</span>';
}

function buildSummaryTableRowsHtml(alerts: StagedReviewAlertRow[]): string {
  return alerts
    .map((a, idx) => {
      const accountDetail = [
        `<strong>${escapeHtml(a.accountName)}</strong>`,
        a.budgetName ? `<div style="font-size:11px;color:#475569;">Budget: ${escapeHtml(a.budgetName)}</div>` : '',
        a.scopeLabel && a.scopeLabel !== 'Subscription'
          ? `<div style="font-size:11px;color:#475569;">${escapeHtml(a.scopeLabel)}</div>`
          : '',
        `<div style="font-size:10.5px;color:#64748b;font-family:Consolas,monospace;">${escapeHtml(a.accountId)}</div>`,
      ]
        .filter(Boolean)
        .join('');

      const toHtml = a.intendedTo.length > 0 ? escapeHtml(a.intendedTo.join(', ')) : '<em>None</em>';
      const ccHtml = a.intendedCc.length > 0 ? escapeHtml(a.intendedCc.join(', ')) : '<span style="color:#94a3b8;">—</span>';
      const sourcesHtml = [
        a.recipientSources.length > 0 ? escapeHtml(a.recipientSources.join(', ')) : '<span style="color:#94a3b8;">—</span>',
        a.usedFallback
          ? '<div><span style="display:inline-block;margin-top:3px;padding:1px 6px;border-radius:4px;background:#fef3c7;color:#92400e;font-size:10px;font-weight:700;">Fallback Used</span></div>'
          : '',
      ].join('');

      return `
      <tr style="border-bottom:1px solid #e2e8f0;vertical-align:top;">
        <td style="padding:8px 8px;font-weight:700;color:#475569;">#${idx + 1}</td>
        <td style="padding:8px 8px;white-space:nowrap;">${kindBadgeHtml(a.alertKind)}</td>
        <td style="padding:8px 8px;text-transform:uppercase;font-weight:700;color:#0369a1;font-size:11px;">${escapeHtml(a.cloudProvider)}</td>
        <td style="padding:8px 8px;">${accountDetail}</td>
        <td style="padding:8px 8px;">
          <div style="font-weight:600;color:#0f172a;">${escapeHtml(a.metricSummary)}</div>
          <div style="font-size:11px;color:#64748b;margin-top:2px;">Period: ${escapeHtml(a.evaluationPeriod)}</div>
        </td>
        <td style="padding:8px 8px;word-break:break-word;font-size:11.5px;color:#0f172a;">${toHtml}</td>
        <td style="padding:8px 8px;word-break:break-word;font-size:11.5px;color:#475569;">${ccHtml}</td>
        <td style="padding:8px 8px;font-size:11px;color:#475569;">${sourcesHtml}</td>
      </tr>`;
    })
    .join('');
}

export function buildAlertReviewDigestHtml(
  runDate: string,
  alerts: StagedReviewAlertRow[]
): string {
  const thresholdCount = alerts.filter((a) => a.alertKind === 'budget_threshold').length;
  const burstCount = alerts.filter((a) => a.alertKind === 'azure_daily_burst').length;

  const summarySection =
    alerts.length === 0
      ? `<div style="padding:20px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;color:#166534;">
           <h2 style="margin:0 0 6px;font-size:16px;">All Clear — 0 Alerts Generated on ${escapeHtml(runDate)}</h2>
           <p style="margin:0;font-size:13px;line-height:1.5;">
             Both the multi-cloud budget threshold evaluator and the Azure daily cost-burst evaluator completed with zero triggered alerts. No end-user emails were queued or sent.
           </p>
         </div>`
      : `<h2 style="margin:0 0 10px;font-size:15px;color:#0f172a;text-transform:uppercase;letter-spacing:0.4px;">Intended Recipients &amp; Alert Summary</h2>
         <table style="width:100%;border-collapse:collapse;font-size:12px;border:1px solid #cbd5e1;background:#ffffff;">
           <thead>
             <tr style="background:#f8fafc;border-bottom:2px solid #cbd5e1;text-align:left;">
               <th style="padding:8px;">#</th>
               <th style="padding:8px;">Type</th>
               <th style="padding:8px;">Cloud</th>
               <th style="padding:8px;">Account / Subscription</th>
               <th style="padding:8px;">Metric</th>
               <th style="padding:8px;">Supposed To</th>
               <th style="padding:8px;">Supposed CC</th>
               <th style="padding:8px;">Sources</th>
             </tr>
           </thead>
           <tbody>${buildSummaryTableRowsHtml(alerts)}</tbody>
         </table>`;

  const alertPagesHtml = alerts
    .map((a, idx) => {
      const embeddedBody = extractEmbeddableEmailBody(a.htmlContent);
      const toStr = a.intendedTo.length > 0 ? a.intendedTo.join(', ') : 'None';
      const ccStr = a.intendedCc.length > 0 ? a.intendedCc.join(', ') : 'None';
      const srcStr = a.recipientSources.length > 0 ? a.recipientSources.join(', ') : 'N/A';

      return `
      <div class="alert-page" style="page-break-before:always;break-before:page;">
        <div style="background:#0f172a;color:#ffffff;padding:14px 18px;border-radius:8px 8px 0 0;">
          <div style="margin-bottom:6px;">
            <span style="display:inline-block;padding:2px 8px;border-radius:999px;background:#334155;color:#f8fafc;font-size:11px;font-weight:700;margin-right:8px;">Alert ${idx + 1} of ${alerts.length}</span>
            ${kindBadgeHtml(a.alertKind)}
            ${a.usedFallback ? '<span style="display:inline-block;margin-left:8px;padding:2px 8px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:10.5px;font-weight:700;">Fallback Routing</span>' : ''}
          </div>
          <div style="font-size:15px;font-weight:700;line-height:1.35;">${escapeHtml(a.subject)}</div>
        </div>
        <table style="width:100%;border-collapse:collapse;font-size:12px;background:#f8fafc;border:1px solid #cbd5e1;border-top:none;margin-bottom:14px;">
          <tr style="border-bottom:1px solid #e2e8f0;">
            <td style="padding:7px 12px;color:#475569;font-weight:700;width:140px;">Supposed To</td>
            <td style="padding:7px 12px;color:#0f172a;font-weight:600;word-break:break-word;">${escapeHtml(toStr)}</td>
          </tr>
          <tr style="border-bottom:1px solid #e2e8f0;">
            <td style="padding:7px 12px;color:#475569;font-weight:700;">Supposed CC</td>
            <td style="padding:7px 12px;color:#334155;word-break:break-word;">${escapeHtml(ccStr)}</td>
          </tr>
          <tr style="border-bottom:1px solid #e2e8f0;">
            <td style="padding:7px 12px;color:#475569;font-weight:700;">Account / Scope</td>
            <td style="padding:7px 12px;color:#334155;">${escapeHtml(a.cloudProvider.toUpperCase())} &bull; ${escapeHtml(a.accountName)} (${escapeHtml(a.accountId)})${a.scopeLabel ? ` &bull; ${escapeHtml(a.scopeLabel)}` : ''}${a.budgetName ? ` &bull; Budget: ${escapeHtml(a.budgetName)}` : ''}</td>
          </tr>
          <tr>
            <td style="padding:7px 12px;color:#475569;font-weight:700;">Sources / Period</td>
            <td style="padding:7px 12px;color:#334155;">${escapeHtml(srcStr)} &bull; Period: ${escapeHtml(a.evaluationPeriod)} &bull; Staged: ${escapeHtml(a.createdAt || runDate)}</td>
          </tr>
        </table>
        <div style="border:1px solid #cbd5e1;border-radius:8px;padding:12px;background:#f1f5f9;">
          ${embeddedBody}
        </div>
      </div>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>FinOps Alert Review Digest - ${escapeHtml(runDate)}</title>
  <style>
    @page { size: A4; margin: 12mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { margin: 0; padding: 18px; font-family: 'Segoe UI', Arial, sans-serif; color: #0f172a; background: #ffffff; }
    table { page-break-inside: auto; }
    tr { page-break-inside: avoid; break-inside: avoid; }
  </style>
</head>
<body>
  <div style="background:linear-gradient(135deg,#0f172a 0%,#1e293b 100%);color:#ffffff;padding:20px 24px;border-radius:10px;margin-bottom:18px;">
    <div style="display:inline-block;padding:3px 10px;border-radius:999px;background:#d97706;color:#ffffff;font-size:11px;font-weight:700;letter-spacing:0.5px;margin-bottom:8px;">
      REVIEW MODE &bull; 0 EMAILS SENT TO END USERS
    </div>
    <h1 style="margin:0;font-size:22px;">FinOps Alert Review Digest</h1>
    <p style="margin:4px 0 0;font-size:13px;color:#cbd5e1;">Run Date: ${escapeHtml(runDate)} &bull; Compiled Threshold &amp; Azure Daily Burst Alerts</p>
  </div>

  <table style="width:100%;border-collapse:separate;border-spacing:10px 0;margin:0 -10px 18px;">
    <tr>
      <td style="width:33%;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;padding:12px 14px;">
        <div style="font-size:11px;color:#64748b;text-transform:uppercase;font-weight:700;">Total Alerts Held</div>
        <div style="font-size:24px;font-weight:800;color:#0f172a;margin-top:4px;">${alerts.length}</div>
      </td>
      <td style="width:33%;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:12px 14px;">
        <div style="font-size:11px;color:#b45309;text-transform:uppercase;font-weight:700;">Budget Threshold Alerts</div>
        <div style="font-size:24px;font-weight:800;color:#b45309;margin-top:4px;">${thresholdCount}</div>
      </td>
      <td style="width:33%;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:12px 14px;">
        <div style="font-size:11px;color:#b91c1c;text-transform:uppercase;font-weight:700;">Azure Burst Alerts</div>
        <div style="font-size:24px;font-weight:800;color:#dc2626;margin-top:4px;">${burstCount}</div>
      </td>
    </tr>
  </table>

  ${summarySection}
  ${alertPagesHtml}
</body>
</html>`;
}

export function buildReviewDigestEmailContent(params: {
  runDate: string;
  alerts: StagedReviewAlertRow[];
  pdfFilename?: string | null;
  pdfSkippedReason?: string | null;
}): { subject: string; html: string; text: string } {
  const { runDate, alerts, pdfFilename, pdfSkippedReason } = params;
  const thresholdCount = alerts.filter((a) => a.alertKind === 'budget_threshold').length;
  const burstCount = alerts.filter((a) => a.alertKind === 'azure_daily_burst').length;

  const subject =
    alerts.length > 0
      ? `[Alert Review Digest] ${runDate} — ${alerts.length} Alert(s) Held for Review (${thresholdCount} Threshold, ${burstCount} Burst)`
      : `[Alert Review Digest] ${runDate} — 0 Alerts Generated (All Clear)`;

  const attachmentNote =
    alerts.length === 0
      ? ''
      : pdfFilename
      ? `<div style="margin:0 0 16px;padding:12px 14px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;font-size:13px;color:#1e3a8a;">
           <strong>Attached PDF:</strong> <code>${escapeHtml(pdfFilename)}</code> contains the full summary matrix plus every generated alert email rendered verbatim (with intended <strong>To</strong> and <strong>CC</strong> recipients).
         </div>`
      : `<div style="margin:0 0 16px;padding:12px 14px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;font-size:13px;color:#92400e;">
           <strong>PDF Note:</strong> ${escapeHtml(pdfSkippedReason || 'PDF attachment was not generated; see the server HTML digest.')}
         </div>`;

  const bodySection =
    alerts.length === 0
      ? `<div style="padding:18px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;color:#166534;font-size:13.5px;line-height:1.5;">
           <strong>All Clear:</strong> Zero budget threshold alerts and zero Azure daily cost-burst alerts were triggered today (${escapeHtml(runDate)}). No end-user emails were queued or sent.
         </div>`
      : `<table style="width:100%;border-collapse:collapse;font-size:12px;border:1px solid #cbd5e1;">
           <thead>
             <tr style="background:#f8fafc;border-bottom:2px solid #cbd5e1;text-align:left;">
               <th style="padding:8px;">#</th>
               <th style="padding:8px;">Type</th>
               <th style="padding:8px;">Cloud</th>
               <th style="padding:8px;">Account / Subscription</th>
               <th style="padding:8px;">Metric</th>
               <th style="padding:8px;">Supposed To</th>
               <th style="padding:8px;">Supposed CC</th>
               <th style="padding:8px;">Sources</th>
             </tr>
           </thead>
           <tbody>${buildSummaryTableRowsHtml(alerts)}</tbody>
         </table>`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:20px;background:#f1f5f9;font-family:'Segoe UI',Arial,sans-serif;color:#0f172a;">
  <div style="max-width:860px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
    <div style="background:linear-gradient(135deg,#0f172a 0%,#1e293b 100%);padding:20px 24px;color:#ffffff;">
      <div style="display:inline-block;padding:3px 10px;border-radius:999px;background:#d97706;color:#ffffff;font-size:11px;font-weight:700;margin-bottom:8px;">
        ALERT REVIEW MODE &bull; NO END-USER EMAILS SENT
      </div>
      <h1 style="margin:0;font-size:20px;">Daily FinOps Alert Review Digest</h1>
      <p style="margin:4px 0 0;font-size:12.5px;color:#cbd5e1;">Run Date: ${escapeHtml(runDate)} &bull; Total Held: ${alerts.length} (${thresholdCount} Threshold, ${burstCount} Burst)</p>
    </div>
    <div style="padding:20px 24px;">
      ${attachmentNote}
      ${bodySection}
      <p style="margin:18px 0 0;padding-top:12px;border-top:1px solid #e2e8f0;font-size:11px;color:#94a3b8;text-align:center;">
        Cloud Cost Intelligence &amp; FinOps Governance Platform &bull; Review Digest (ALERT_DELIVERY_MODE=${escapeHtml(getAlertDeliveryMode())})
      </p>
    </div>
  </div>
</body>
</html>`;

  const textLines = [
    subject,
    `Run Date: ${runDate}`,
    `Delivery Mode: ${getAlertDeliveryMode()} (0 emails sent to end users)`,
    `Total Alerts Held: ${alerts.length} (${thresholdCount} Threshold, ${burstCount} Azure Burst)`,
    pdfFilename ? `Attached PDF: ${pdfFilename}` : pdfSkippedReason || '',
    '',
    ...alerts.map((a, idx) =>
      [
        `#${idx + 1} [${a.alertKind}] ${a.cloudProvider.toUpperCase()} "${a.accountName}" (${a.accountId})`,
        `   Metric: ${a.metricSummary}`,
        `   Subject: ${a.subject}`,
        `   Supposed To: ${a.intendedTo.join(', ') || 'None'}`,
        `   Supposed CC: ${a.intendedCc.join(', ') || 'None'}`,
      ].join('\n')
    ),
  ].filter((l) => l !== '');

  return { subject, html, text: textLines.join('\n') };
}

export async function compileAndSendAlertReviewDigest(options?: {
  date?: string;
  to?: string | string[];
  dryRun?: boolean;
  htmlOnly?: boolean;
  includeSent?: boolean;
}): Promise<AlertReviewDigestCompileResult> {
  const runDate = options?.date && /^\d{4}-\d{2}-\d{2}$/.test(options.date)
    ? options.date
    : getLocalDateKey();
  const dryRun = Boolean(options?.dryRun);
  const alerts = await loadStagedReviewAlerts({
    runDate,
    includeAlreadySent: options?.includeSent,
  });

  const thresholdCount = alerts.filter((a) => a.alertKind === 'budget_threshold').length;
  const burstCount = alerts.filter((a) => a.alertKind === 'azure_daily_burst').length;

  if (!fs.existsSync(REPORTS_DIR)) {
    fs.mkdirSync(REPORTS_DIR, { recursive: true });
  }
  const htmlPath = path.join(REPORTS_DIR, `Alert_Review_Digest_${runDate}.html`);
  const targetPdfPath = path.join(REPORTS_DIR, `Alert_Review_Digest_${runDate}.pdf`);
  const compiledHtml = buildAlertReviewDigestHtml(runDate, alerts);
  fs.writeFileSync(htmlPath, compiledHtml, 'utf-8');

  let pdfPath: string | null = null;
  let pdfError: string | undefined;
  let attachments: Array<{ filename: string; content: Buffer; contentType: string }> | undefined;
  let attachedPdfName: string | null = null;
  let pdfSkippedReason: string | null = null;

  if (alerts.length > 0 && !options?.htmlOnly) {
    const pdfRes = renderHtmlFileToPdf(htmlPath, targetPdfPath);
    if (pdfRes.generated && pdfRes.pdfPath) {
      pdfPath = pdfRes.pdfPath;
      const pdfBuf = fs.readFileSync(pdfRes.pdfPath);
      if (pdfBuf.byteLength <= MAX_PDF_ATTACHMENT_BYTES) {
        attachedPdfName = path.basename(pdfRes.pdfPath);
        attachments = [
          {
            filename: attachedPdfName,
            content: pdfBuf,
            contentType: 'application/pdf',
          },
        ];
      } else {
        pdfSkippedReason = `Generated PDF at ${pdfRes.pdfPath} (${(pdfBuf.byteLength / (1024 * 1024)).toFixed(2)} MB) exceeded 3 MB attachment limit.`;
      }
    } else {
      pdfError = pdfRes.reason || 'Failed rendering PDF.';
      pdfSkippedReason = `PDF generation unavailable (${pdfError}); review HTML saved at ${htmlPath}.`;
    }
  }

  const recipients = resolveAlertReviewEmails(options?.to);
  if (recipients.length === 0) {
    return {
      runDate,
      totalAlerts: alerts.length,
      thresholdCount,
      burstCount,
      htmlPath,
      pdfPath,
      pdfError,
      recipients: [],
      sent: false,
      transport: 'none',
      error: 'No ALERT_REVIEW_EMAIL or ALERT_EMAIL_TO configured.',
    };
  }

  const { subject, html, text } = buildReviewDigestEmailContent({
    runDate,
    alerts,
    pdfFilename: attachedPdfName,
    pdfSkippedReason,
  });

  // Dynamic import breaks circular dependency with accountBudgetService.ts
  const { deliverHtmlEmail } = await import('./accountBudgetService.ts');
  const delivery = await deliverHtmlEmail({
    recipients,
    subject,
    html,
    text,
    previewFilename: `alert-review-digest-${runDate}-${Date.now()}.html`,
    dryRun,
    attachments,
    auditCategory: 'alert-review-digest',
    auditSource: 'alertReviewService',
  });

  if (!dryRun && delivery.sent && alerts.length > 0) {
    await markReviewAlertsDigestSent(alerts.map((a) => a.id));
  }

  return {
    runDate,
    totalAlerts: alerts.length,
    thresholdCount,
    burstCount,
    htmlPath,
    pdfPath,
    pdfError,
    recipients,
    sent: delivery.sent,
    transport: delivery.transport,
    previewPath: delivery.previewPath,
    error: delivery.error,
  };
}
