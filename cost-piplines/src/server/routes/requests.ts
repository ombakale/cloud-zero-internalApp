import { Router, Request, Response } from 'express';
import { query, queryOne, execute, withTransaction, insertMany, isDbConfigured, type Queryable, db } from '../db.ts';
import { ClientSecretCredential } from '@azure/identity';
import { recordEmailAudit } from '../../logging/auditLogger.ts';
import { requireAuth, requireRole } from '../auth/middleware.ts';

const router = Router();

async function sendRequestNotificationEmail(reqData: any) {
  const sender = process.env.SENDER_EMAIL?.trim() || 'omparashuram.b@company.com';
  const recipients = ['ankit.a@company.com', 'omparashuram.b@company.com'];
  const subject = `AWS Account Provisioning Request: ${reqData.projectName} (${reqData.division})`;

  try {
    const tenantId = process.env.AZURE_TENANT_ID || process.env.AZURE_AD_TENANT_ID;
    const clientId = process.env.AZURE_CLIENT_ID || process.env.AZURE_AD_CLIENT_ID;
    const clientSecret = process.env.AZURE_CLIENT_SECRET || process.env.AZURE_AD_CLIENT_SECRET;

    if (!tenantId || !clientId || !clientSecret) {
      console.warn('⚠️ [Email] Azure credentials missing. Skipping automated notification.');
      recordEmailAudit({
        category: 'account-request',
        source: 'routes/requests',
        to: recipients,
        from: sender,
        subject,
        transport: 'none',
        status: 'skipped',
        error: 'Azure credentials missing',
      });
      return;
    }

    const credential = new ClientSecretCredential(tenantId, clientId, clientSecret);
    const { token } = await credential.getToken('https://graph.microsoft.com/.default');

    const htmlContent = `
      <div style="font-family: Arial, sans-serif; max-width: 650px; margin: 0 auto; color: #1e293b; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden;">
        <div style="background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%); padding: 24px; color: #ffffff;">
          <h2 style="margin: 0 0 6px 0; font-size: 20px;">AWS Account Provisioning Request</h2>
          <p style="margin: 0; font-size: 13px; opacity: 0.9;">Cloud Cost Intelligence &amp; FinOps Governance Portal</p>
        </div>
        
        <div style="padding: 24px;">
          <p style="margin-top: 0; font-size: 15px; font-weight: bold;">Dear Ankit &amp; Om,</p>
          <p style="font-size: 14px; line-height: 1.5; color: #475569;">
            A new AWS Account Request has been submitted by <strong>${reqData.submitterName || reqData.submitterEmail}</strong> (<code>${reqData.submitterEmail}</code>).
          </p>

          <table style="width: 100%; border-collapse: collapse; margin-top: 18px; font-size: 13px;">
            <thead>
              <tr style="background: #f8fafc; border-bottom: 2px solid #e2e8f0; text-align: left;">
                <th style="padding: 10px; color: #475569;" colspan="2">1. Project &amp; Department Information</th>
              </tr>
            </thead>
            <tbody>
              <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 10px; color: #64748b; width: 40%;">Division / BU:</td><td style="padding: 8px 10px; font-weight: bold;">${reqData.division}</td></tr>
              <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 10px; color: #64748b;">Project / Dept:</td><td style="padding: 8px 10px; font-weight: bold;">${reqData.projectName}</td></tr>
              <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 10px; color: #64748b;">Environments:</td><td style="padding: 8px 10px;">${reqData.accountEnvironment || 'DEV, UAT, PROD'}</td></tr>
              <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 10px; color: #64748b;">Point of Contact:</td><td style="padding: 8px 10px;">${reqData.pointOfContact}</td></tr>
              <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 10px; color: #64748b;">Account Manager:</td><td style="padding: 8px 10px;">${reqData.accountManager || 'N/A'}</td></tr>
              <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 10px; color: #64748b;">Business Justification:</td><td style="padding: 8px 10px;">${reqData.businessJustification || 'N/A'}</td></tr>
            </tbody>
          </table>

          <table style="width: 100%; border-collapse: collapse; margin-top: 18px; font-size: 13px;">
            <thead>
              <tr style="background: #f8fafc; border-bottom: 2px solid #e2e8f0; text-align: left;">
                <th style="padding: 10px; color: #475569;" colspan="2">2. Account Configuration &amp; Governance</th>
              </tr>
            </thead>
            <tbody>
              <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 10px; color: #64748b; width: 40%;">Admin Emails:</td><td style="padding: 8px 10px; font-weight: bold;">${Array.isArray(reqData.adminEmails) ? reqData.adminEmails.join(', ') : reqData.adminEmails}</td></tr>
              <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 10px; color: #64748b;">Managed By CloudZero:</td><td style="padding: 8px 10px;">${reqData.managedByCloudZero ? 'Yes' : 'No'}</td></tr>
              <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 10px; color: #64748b;">External Audiences:</td><td style="padding: 8px 10px;">${reqData.externalAudienceAccess ? 'Yes' : 'No'}</td></tr>
              <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 10px; color: #64748b;">Customer / Conf Data:</td><td style="padding: 8px 10px;">${reqData.storesCustomerData ? 'Yes' : 'No'} / ${reqData.storesConfidentialData ? 'Yes' : 'No'}</td></tr>
            </tbody>
          </table>

          <table style="width: 100%; border-collapse: collapse; margin-top: 18px; font-size: 13px;">
            <thead>
              <tr style="background: #f8fafc; border-bottom: 2px solid #e2e8f0; text-align: left;">
                <th style="padding: 10px; color: #475569;" colspan="2">3. Financials &amp; Budget</th>
              </tr>
            </thead>
            <tbody>
              <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 10px; color: #64748b; width: 40%;">Estimated Monthly Cost:</td><td style="padding: 8px 10px; font-size: 14px; font-weight: bold; color: #16a34a;">$${Number(reqData.estimatedMonthlyCost || 0).toLocaleString()} USD</td></tr>
              <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 10px; color: #64748b;">WBS Code:</td><td style="padding: 8px 10px;">${reqData.wbsCode || 'N/A'}</td></tr>
              <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 10px; color: #64748b;">Cost Center:</td><td style="padding: 8px 10px;">${reqData.costCenter || 'N/A'}</td></tr>
              <tr style="border-bottom: 1px solid #f1f5f9;"><td style="padding: 8px 10px; color: #64748b;">BU Finance Controller:</td><td style="padding: 8px 10px;">${reqData.buFinanceController || 'N/A'}</td></tr>
            </tbody>
          </table>

          <div style="margin-top: 24px; padding: 14px; background: #eef2ff; border: 1px solid #c7d2fe; border-radius: 8px; text-align: center;">
            <p style="margin: 0 0 8px 0; font-size: 13px; color: #3730a3; font-weight: bold;">Review and approve this request directly in the FinOps Admin Command Center.</p>
            <p style="margin: 0; font-size: 11px; color: #6366f1;">Request ID: ${reqData.id || reqData.legacyId || 'New'} &bull; Submitted: ${new Date().toLocaleString()}</p>
          </div>
        </div>
      </div>
    `;

    const res = await fetch(
      `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(sender)}/sendMail`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: {
            subject,
            body: { contentType: 'HTML', content: htmlContent },
            toRecipients: recipients.map((address) => ({ emailAddress: { address } })),
          },
          saveToSentItems: true,
        }),
      }
    );

    if (res.status === 202) {
      console.log('📧 [Automated Email] Request email dispatched via Microsoft Graph to:', recipients.join(', '));
      recordEmailAudit({
        category: 'account-request',
        source: 'routes/requests',
        to: recipients,
        from: sender,
        subject,
        transport: 'graph',
        status: 'sent',
      });
    } else {
      const errText = await res.text();
      console.warn(`⚠️ [Automated Email] Graph sendMail returned status ${res.status}:`, errText);
      recordEmailAudit({
        category: 'account-request',
        source: 'routes/requests',
        to: recipients,
        from: sender,
        subject,
        transport: 'graph',
        status: 'failed',
        error: `HTTP ${res.status}: ${errText.slice(0, 300)}`,
      });
    }
  } catch (emailErr: any) {
    console.error('⚠️ [Automated Email] Failed to send email via Graph:', emailErr.message);
    recordEmailAudit({
      category: 'account-request',
      source: 'routes/requests',
      to: recipients,
      from: sender,
      subject,
      transport: 'graph',
      status: 'failed',
      error: emailErr?.message || String(emailErr),
    });
  }
}

function toBool(val: any): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    return s === 'yes' || s === 'true' || s === '1';
  }
  if (typeof val === 'number') return val === 1;
  return false;
}

function toDecimal(val: any): number | null {
  if (val == null || val === '') return null;
  const num = typeof val === 'number' ? val : parseFloat(String(val).replace(/[^0-9.-]/g, ''));
  return isNaN(num) ? null : num;
}

function formatAccountRequest(r: any) {
  return {
    id: r.legacyId || String(r.id),
    sqlId: r.id,
    submittedAt: r.submittedAt ? r.submittedAt.toISOString() : new Date().toISOString(),
    submitterEmail: r.submitterEmail,
    submitterName: r.submitterName || r.submitterEmail?.split('@')[0] || '',
    status: r.status || 'pending',
    adminNotes: r.adminNotes || '',
    adminComment: r.adminNotes || '',
    reviewedBy: r.reviewedByName || (r.reviewedBy ? r.reviewedBy.name : null) || null,
    reviewedAt: r.reviewedAt ? r.reviewedAt.toISOString() : null,

    // Step 1 - Project Info
    division: r.division || '',
    projectName: r.projectName || '',
    accountEnvironment:
      r.environments && r.environments.length > 0
        ? r.environments.map((e: any) => e.environment).join(', ')
        : '',
    businessJustification: r.businessJustification || '',
    pointOfContact: r.pointOfContact || '',
    accountManager: r.accountManager || '',

    // Step 2 - Account Config
    adminEmails: r.adminEmails ? r.adminEmails.map((a: any) => a.email) : [],
    managedByCloudZero: r.managedByCloudZero ? 'Yes' : 'No',
    externalAudienceAccess: r.externalAudienceAccess ? 'Yes' : 'No',
    storesCustomerData: r.storesCustomerData ? 'Yes' : 'No',
    customerDataDetails: r.customerDataDetails || '',
    storesConfidentialData: r.storesConfidentialData ? 'Yes' : 'No',

    // Step 3 - Financials
    estimatedMonthlyCost: r.estimatedMonthlyCost != null ? Number(r.estimatedMonthlyCost).toString() : '0',
    costChargedBack: r.costChargedBack ? 'Yes' : 'No',
    foreseenInBudget: r.foreseenInBudget ? 'Yes' : 'No',
    wbsCode: r.wbsCode || '',
    costCenter: r.costCenter || '',
    awsPartnershipRelated: r.awsPartnershipRelated ? 'Yes' : 'No',
    budgetAlertEmails: r.budgetAlertEmails ? r.budgetAlertEmails.map((b: any) => b.email) : [],
    buFinanceController: r.buFinanceController || '',
    statusHistory: r.statusHistory || [],
  };
}

async function hydrateRequests(runner: Queryable, rows: any[]): Promise<any[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [envs, admins, budgets, history] = await Promise.all([
    runner.query<{ requestId: number; environment: string }>(
      `SELECT request_id AS "requestId", environment FROM account_request_environments WHERE request_id = ANY($1::int[])`,
      [ids]
    ),
    runner.query<{ requestId: number; email: string }>(
      `SELECT request_id AS "requestId", email FROM account_request_admin_emails WHERE request_id = ANY($1::int[])`,
      [ids]
    ),
    runner.query<{ requestId: number; email: string }>(
      `SELECT request_id AS "requestId", email FROM account_request_budget_alert_emails WHERE request_id = ANY($1::int[])`,
      [ids]
    ),
    runner.query<any>(
      `SELECT id, request_id AS "requestId", from_status AS "fromStatus", to_status AS "toStatus",
              note, changed_by_user_id AS "changedByUserId", changed_by_name AS "changedByName",
              changed_at AS "changedAt"
       FROM account_request_status_history
       WHERE request_id = ANY($1::int[])
       ORDER BY changed_at DESC`,
      [ids]
    ),
  ]);

  const groupBy = <T extends { requestId: number }>(list: T[]) => {
    const map = new Map<number, T[]>();
    for (const item of list) {
      const arr = map.get(item.requestId);
      if (arr) arr.push(item);
      else map.set(item.requestId, [item]);
    }
    return map;
  };

  const envMap = groupBy(envs);
  const adminMap = groupBy(admins);
  const budgetMap = groupBy(budgets);
  const historyMap = groupBy(history);

  return rows.map((r) => ({
    ...r,
    environments: envMap.get(r.id) || [],
    adminEmails: adminMap.get(r.id) || [],
    budgetAlertEmails: budgetMap.get(r.id) || [],
    statusHistory: historyMap.get(r.id) || [],
  }));
}

const REQUEST_SELECT_COLS = `
  ar.id,
  ar.legacy_id AS "legacyId",
  ar.submitted_at AS "submittedAt",
  ar.submitted_by_user_id AS "submittedByUserId",
  ar.submitter_email AS "submitterEmail",
  ar.submitter_name AS "submitterName",
  ar.status,
  ar.admin_notes AS "adminNotes",
  ar.reviewed_by_user_id AS "reviewedByUserId",
  COALESCE(ar.reviewed_by_name, ru.name) AS "reviewedByName",
  ar.reviewed_at AS "reviewedAt",
  ar.division,
  ar.project_name AS "projectName",
  ar.business_justification AS "businessJustification",
  ar.point_of_contact AS "pointOfContact",
  ar.account_manager AS "accountManager",
  ar.managed_by_CloudZero AS "managedByCloudZero",
  ar.external_audience_access AS "externalAudienceAccess",
  ar.stores_customer_data AS "storesCustomerData",
  ar.customer_data_details AS "customerDataDetails",
  ar.stores_confidential_data AS "storesConfidentialData",
  ar.estimated_monthly_cost AS "estimatedMonthlyCost",
  ar.cost_charged_back AS "costChargedBack",
  ar.foreseen_in_budget AS "foreseenInBudget",
  ar.wbs_code AS "wbsCode",
  ar.cost_center AS "costCenter",
  ar.aws_partnership_related AS "awsPartnershipRelated",
  ar.bu_finance_controller AS "buFinanceController"
`;

// 1. Get all account requests
router.get('/', async (req: Request, res: Response) => {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({ error: 'DB_ERROR', message: 'Database is not connected.' });
    }

    const { status, email } = req.query;
    const conditions: string[] = [];
    const params: any[] = [];
    if (status && typeof status === 'string' && status !== 'all') {
      params.push(status);
      conditions.push(`ar.status = $${params.length}`);
    }
    if (email && typeof email === 'string') {
      params.push(email.toLowerCase());
      conditions.push(`ar.submitter_email = $${params.length}`);
    }
    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const rows = await query<any>(
      `SELECT ${REQUEST_SELECT_COLS}
       FROM account_requests ar
       LEFT JOIN users ru ON ru.id = ar.reviewed_by_user_id
       ${whereSql}
       ORDER BY ar.submitted_at DESC`,
      params
    );

    const requests = await hydrateRequests(db, rows);
    const formatted = requests.map(formatAccountRequest);
    res.json({ success: true, count: formatted.length, data: formatted });
  } catch (err: any) {
    console.error('Fetch requests error:', err.message);
    res.status(500).json({ error: 'DB_ERROR', message: err.message });
  }
});

// 2. Submit a new account request
router.post('/', async (req: Request, res: Response) => {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({ error: 'DB_ERROR', message: 'Database is not connected.' });
    }

    const body = req.body;
    const submitterEmail = (body.submitterEmail || body.pointOfContact || '').trim().toLowerCase();

    if (!submitterEmail) {
      return res.status(400).json({ error: 'Submitter email is required.' });
    }

    let submittedByUserId: number | null = null;
    const submitterDisplayName = (body.submitterName || submitterEmail.split('@')[0].replace(/[._-]/g, ' ')).trim();
    const existingUser = await queryOne<{ id: number }>(
      'SELECT id FROM users WHERE email = $1',
      [submitterEmail]
    );
    if (existingUser) {
      submittedByUserId = existingUser.id;
    } else {
      const createdSsoUser = await queryOne<{ id: number }>(
        `INSERT INTO users (name, email, password_hash, password_algo, department, role, provider, last_login_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
         ON CONFLICT (email) DO NOTHING
         RETURNING id`,
        [
          submitterDisplayName,
          submitterEmail,
          'SSO_MANAGED_AZURE_AD',
          'sso',
          (body.division || 'Digital Engineering').trim(),
          'basic',
          'azure-ad',
        ]
      ).catch(() => null);
      if (createdSsoUser) {
        submittedByUserId = createdSsoUser.id;
      }
    }

    // Parse environments
    let envList: string[] = [];
    if (Array.isArray(body.accountEnvironment)) {
      envList = body.accountEnvironment.map((e: any) => String(e).trim()).filter(Boolean);
    } else if (typeof body.accountEnvironment === 'string') {
      envList = body.accountEnvironment
        .split(',')
        .map((e: string) => e.trim())
        .filter(Boolean);
    }
    envList = Array.from(new Set(envList));

    // Parse admin emails
    let adminEmailList: string[] = [];
    if (Array.isArray(body.adminEmails)) {
      adminEmailList = body.adminEmails.map((e: any) => String(e).trim().toLowerCase()).filter(Boolean);
    } else if (typeof body.adminEmails === 'string') {
      adminEmailList = body.adminEmails.split(',').map((e: string) => e.trim().toLowerCase()).filter(Boolean);
    }
    adminEmailList = Array.from(new Set(adminEmailList));
    if (adminEmailList.length === 0 && submitterEmail) {
      adminEmailList.push(submitterEmail);
    }

    // Parse budget alert emails
    let budgetEmailList: string[] = [];
    if (Array.isArray(body.budgetAlertEmails)) {
      budgetEmailList = body.budgetAlertEmails.map((e: any) => String(e).trim().toLowerCase()).filter(Boolean);
    } else if (typeof body.budgetAlertEmails === 'string') {
      budgetEmailList = body.budgetAlertEmails.split(',').map((e: string) => e.trim().toLowerCase()).filter(Boolean);
    }
    budgetEmailList = Array.from(new Set(budgetEmailList));

    const legacyId = body.id || `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const submitterName = body.submitterName || submitterEmail.split('@')[0];

    const newRequest = await withTransaction(async (tx) => {
      const inserted = await tx.queryOne<{ id: number }>(
        `INSERT INTO account_requests (
          legacy_id, submitter_email, submitter_name, submitted_by_user_id, status,
          division, project_name, business_justification, point_of_contact, account_manager,
          managed_by_CloudZero, external_audience_access, stores_customer_data, customer_data_details,
          stores_confidential_data, estimated_monthly_cost, cost_charged_back, foreseen_in_budget,
          wbs_code, cost_center, aws_partnership_related, bu_finance_controller
        ) VALUES (
          $1, $2, $3, $4, 'pending',
          $5, $6, $7, $8, $9,
          $10, $11, $12, $13,
          $14, $15, $16, $17,
          $18, $19, $20, $21
        ) RETURNING id`,
        [
          legacyId,
          submitterEmail,
          submitterName,
          submittedByUserId,
          (body.division || 'General').trim(),
          (body.projectName || 'AWS Account Request').trim(),
          body.businessJustification?.trim() || null,
          (body.pointOfContact || submitterEmail).trim(),
          (body.accountManager || '').trim(),
          toBool(body.managedByCloudZero),
          toBool(body.externalAudienceAccess),
          toBool(body.storesCustomerData),
          body.customerDataDetails?.trim() || null,
          toBool(body.storesConfidentialData),
          toDecimal(body.estimatedMonthlyCost),
          toBool(body.costChargedBack),
          toBool(body.foreseenInBudget),
          body.wbsCode?.trim() || null,
          body.costCenter?.trim() || null,
          toBool(body.awsPartnershipRelated),
          body.buFinanceController?.trim() || null,
        ]
      );

      const reqId = inserted!.id;

      await insertMany(
        tx,
        'account_request_environments',
        ['request_id', 'environment'],
        envList.map((env) => [reqId, env]),
        'ON CONFLICT DO NOTHING'
      );
      await insertMany(
        tx,
        'account_request_admin_emails',
        ['request_id', 'email'],
        adminEmailList.map((em) => [reqId, em]),
        'ON CONFLICT DO NOTHING'
      );
      await insertMany(
        tx,
        'account_request_budget_alert_emails',
        ['request_id', 'email'],
        budgetEmailList.map((em) => [reqId, em]),
        'ON CONFLICT DO NOTHING'
      );
      await tx.execute(
        `INSERT INTO account_request_status_history (request_id, to_status, note, changed_by_name, changed_by_user_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [reqId, 'pending', 'Submitted via portal', submitterName, submittedByUserId]
      );

      const row = await tx.queryOne<any>(
        `SELECT ${REQUEST_SELECT_COLS}
         FROM account_requests ar
         LEFT JOIN users ru ON ru.id = ar.reviewed_by_user_id
         WHERE ar.id = $1`,
        [reqId]
      );
      const [hydrated] = await hydrateRequests(tx, row ? [row] : []);
      return hydrated;
    });

    const formatted = formatAccountRequest(newRequest);

    // Automatically send email to ankit.a@company.com & omparashuram.b@company.com via Microsoft Graph
    sendRequestNotificationEmail(formatted).catch((e) =>
      console.error('Background notification error:', e.message)
    );

    res.status(201).json({
      success: true,
      message: 'Account request submitted successfully.',
      data: formatted,
    });
  } catch (err: any) {
    console.error('Submit request error:', err.message);
    res.status(500).json({ error: 'DB_ERROR', message: err.message });
  }
});

// 3. Update request status (Admin approval/rejection)
const handleStatusUpdate = async (req: Request, res: Response) => {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({ error: 'DB_ERROR', message: 'Database is not connected.' });
    }

    const paramId = req.params.id;
    const numId = parseInt(paramId, 10);
    const existing = !isNaN(numId)
      ? await queryOne<{ id: number; status: string; adminNotes: string | null }>(
          'SELECT id, status, admin_notes AS "adminNotes" FROM account_requests WHERE id = $1 OR legacy_id = $2',
          [numId, paramId]
        )
      : await queryOne<{ id: number; status: string; adminNotes: string | null }>(
          'SELECT id, status, admin_notes AS "adminNotes" FROM account_requests WHERE legacy_id = $1',
          [paramId]
        );

    if (!existing) {
      return res.status(404).json({ error: 'NOT_FOUND', message: `Request '${paramId}' not found.` });
    }

    const { status, adminNotes, adminComment, reviewedBy, reviewerEmail } = req.body;
    const finalNotes = adminNotes !== undefined ? adminNotes : (adminComment !== undefined ? adminComment : null);
    const reviewerName = reviewedBy || 'Admin';

    let reviewerUserId: number | null = null;
    if (reviewerEmail) {
      const rev = await queryOne<{ id: number }>(
        'SELECT id FROM users WHERE email = $1',
        [reviewerEmail.trim().toLowerCase()]
      );
      if (rev) reviewerUserId = rev.id;
    }

    const updated = await withTransaction(async (tx) => {
      await tx.execute(
        `UPDATE account_requests
         SET status = $1, admin_notes = $2, reviewed_by_name = $3, reviewed_by_user_id = $4,
             reviewed_at = NOW(), updated_at = NOW()
         WHERE id = $5`,
        [
          status || existing.status,
          finalNotes !== null ? finalNotes : existing.adminNotes,
          reviewerName,
          reviewerUserId,
          existing.id,
        ]
      );

      if (status && status !== existing.status) {
        await tx.execute(
          `INSERT INTO account_request_status_history (request_id, from_status, to_status, note, changed_by_name, changed_by_user_id)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [existing.id, existing.status, status, finalNotes, reviewerName, reviewerUserId]
        );
      }

      const row = await tx.queryOne<any>(
        `SELECT ${REQUEST_SELECT_COLS}
         FROM account_requests ar
         LEFT JOIN users ru ON ru.id = ar.reviewed_by_user_id
         WHERE ar.id = $1`,
        [existing.id]
      );
      const [hydrated] = await hydrateRequests(tx, row ? [row] : []);
      return hydrated;
    });

    res.json({ success: true, data: formatAccountRequest(updated) });
  } catch (err: any) {
    console.error('Update request status error:', err.message);
    res.status(500).json({ error: 'DB_ERROR', message: err.message });
  }
};

router.put('/:id/status', requireAuth, requireRole('admin'), handleStatusUpdate);
router.patch('/:id/status', requireAuth, requireRole('admin'), handleStatusUpdate);
router.put('/:id', requireAuth, requireRole('admin'), handleStatusUpdate);

// 4. Delete a request
router.delete('/:id', requireAuth, requireRole('admin'), async (req: Request, res: Response) => {
  try {
    if (!isDbConfigured()) {
      return res.status(503).json({ error: 'DB_ERROR', message: 'Database is not connected.' });
    }

    const paramId = req.params.id;
    const numId = parseInt(paramId, 10);
    const existing = !isNaN(numId)
      ? await queryOne<{ id: number }>(
          'SELECT id FROM account_requests WHERE id = $1 OR legacy_id = $2',
          [numId, paramId]
        )
      : await queryOne<{ id: number }>(
          'SELECT id FROM account_requests WHERE legacy_id = $1',
          [paramId]
        );

    if (!existing) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Request not found.' });
    }

    await execute('DELETE FROM account_requests WHERE id = $1', [existing.id]);

    res.json({ success: true, message: 'Request deleted successfully.' });
  } catch (err: any) {
    console.error('Delete request error:', err.message);
    res.status(500).json({ error: 'DB_ERROR', message: err.message });
  }
});

export default router;
