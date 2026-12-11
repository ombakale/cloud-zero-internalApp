import assert from 'node:assert/strict';
import {
  buildAlertReviewDigestHtml,
  buildReviewDigestEmailContent,
  extractEmbeddableEmailBody,
  getAlertDeliveryMode,
  isAlertReviewMode,
  resolveAlertReviewEmails,
  type StagedReviewAlertRow,
} from './alertReviewService.ts';

function runSelfCheck() {
  const prevMode = process.env.ALERT_DELIVERY_MODE;
  const prevReview = process.env.ALERT_REVIEW_EMAIL;
  const prevFallback = process.env.ALERT_EMAIL_TO;

  try {
    // 1. ALERT_DELIVERY_MODE parsing
    delete process.env.ALERT_DELIVERY_MODE;
    assert.equal(getAlertDeliveryMode(), 'review');
    assert.equal(isAlertReviewMode(), true);

    process.env.ALERT_DELIVERY_MODE = 'REVIEW';
    assert.equal(getAlertDeliveryMode(), 'review');

    process.env.ALERT_DELIVERY_MODE = 'anything-else';
    assert.equal(getAlertDeliveryMode(), 'review');

    process.env.ALERT_DELIVERY_MODE = 'live';
    assert.equal(getAlertDeliveryMode(), 'live');
    assert.equal(isAlertReviewMode(), false);

    process.env.ALERT_DELIVERY_MODE = 'LIVE';
    assert.equal(getAlertDeliveryMode(), 'live');

    delete process.env.ALERT_DELIVERY_MODE;

    // 2. Reviewer email resolution
    process.env.ALERT_EMAIL_TO = 'fallback-finops@coforge.com';
    delete process.env.ALERT_REVIEW_EMAIL;
    assert.deepEqual(resolveAlertReviewEmails(), ['fallback-finops@coforge.com']);

    process.env.ALERT_REVIEW_EMAIL = 'reviewer1@coforge.com; Reviewer2@coforge.com, reviewer1@coforge.com';
    assert.deepEqual(resolveAlertReviewEmails(), [
      'reviewer1@coforge.com',
      'reviewer2@coforge.com',
    ]);

    assert.deepEqual(resolveAlertReviewEmails('override@coforge.com'), ['override@coforge.com']);

    // 3. Body extraction
    const extracted = extractEmbeddableEmailBody(
      '<!DOCTYPE html><html><head><style>.x{}</style></head><body style="margin:0;"><div>Hello Alert</div></body></html>'
    );
    assert.equal(extracted, '<div>Hello Alert</div>');

    // 4. Compiled digest HTML with threshold + burst alerts
    const sampleAlerts: StagedReviewAlertRow[] = [
      {
        id: 1,
        runDate: '2026-12-08',
        alertKind: 'budget_threshold',
        dedupKey: 'azure:azure_arm:42:75%:2026-12',
        cloudProvider: 'azure',
        accountId: '/subscriptions/sub-111',
        accountName: 'Prod Data Lake',
        budgetName: 'monthly-cap',
        scopeLabel: 'RG: rg-datalake',
        evaluationPeriod: '2026-12',
        metricSummary: '82.4% (75%) | Spend 41200 / Budget 50000 INR',
        subject: '[BUDGET ALERT - 75%] Azure Budget "monthly-cap" (RG: rg-datalake) (Prod Data Lake) at 82.4%',
        intendedTo: ['owner.a@coforge.com', 'owner.b@coforge.com'],
        intendedCc: ['finops-cc@coforge.com'],
        recipientSources: ['azure_budget_contact', 'rg_owner_tag'],
        usedFallback: false,
        htmlContent: '<html><body><p>Threshold body for Prod Data Lake</p></body></html>',
        textContent: 'Threshold body for Prod Data Lake',
        digestSent: false,
        createdAt: '2026-12-08T09:15:00.000Z',
      },
      {
        id: 2,
        runDate: '2026-12-08',
        alertKind: 'azure_daily_burst',
        dedupKey: '2026-12-07:sub-222',
        cloudProvider: 'azure',
        accountId: 'sub-222',
        accountName: 'AI Sandbox',
        budgetName: null,
        scopeLabel: 'Subscription',
        evaluationPeriod: '2026-12-07',
        metricSummary: '14.5% of 2026-11 (14500 / 100000 INR)',
        subject: '[Azure Cost Burst] AI Sandbox burned 14.5% of 2026-11 spend on 2026-12-07',
        intendedTo: ['backup@coforge.com'],
        intendedCc: [],
        recipientSources: ['fallback'],
        usedFallback: true,
        htmlContent: '<html><body><p>Burst body for AI Sandbox</p></body></html>',
        textContent: 'Burst body for AI Sandbox',
        digestSent: false,
        createdAt: '2026-12-08T09:30:00.000Z',
      },
    ];

    const compiledHtml = buildAlertReviewDigestHtml('2026-12-08', sampleAlerts);
    assert.ok(compiledHtml.includes('Intended Recipients &amp; Alert Summary'));
    assert.ok(compiledHtml.includes('owner.a@coforge.com, owner.b@coforge.com'));
    assert.ok(compiledHtml.includes('finops-cc@coforge.com'));
    assert.ok(compiledHtml.includes('backup@coforge.com'));
    assert.ok(compiledHtml.includes('Threshold body for Prod Data Lake'));
    assert.ok(compiledHtml.includes('Burst body for AI Sandbox'));
    assert.ok(compiledHtml.includes('page-break-before:always'));
    assert.ok(compiledHtml.includes('Fallback Routing'));

    // 5. Compiled digest HTML with 0 alerts ("All Clear")
    const emptyHtml = buildAlertReviewDigestHtml('2026-12-08', []);
    assert.ok(emptyHtml.includes('All Clear — 0 Alerts Generated on 2026-12-08'));

    // 6. Email wrapper content for >0 and 0 alerts
    const nonEmptyEmail = buildReviewDigestEmailContent({
      runDate: '2026-12-08',
      alerts: sampleAlerts,
      pdfFilename: 'Alert_Review_Digest_2026-12-08.pdf',
    });
    assert.ok(nonEmptyEmail.subject.includes('2 Alert(s) Held for Review (1 Threshold, 1 Burst)'));
    assert.ok(nonEmptyEmail.html.includes('Alert_Review_Digest_2026-12-08.pdf'));
    assert.ok(nonEmptyEmail.text.includes('Supposed To: owner.a@coforge.com, owner.b@coforge.com'));
    assert.ok(nonEmptyEmail.text.includes('Supposed CC: finops-cc@coforge.com'));

    const emptyEmail = buildReviewDigestEmailContent({
      runDate: '2026-12-08',
      alerts: [],
    });
    assert.ok(emptyEmail.subject.includes('0 Alerts Generated (All Clear)'));
    assert.ok(emptyEmail.html.includes('All Clear:'));

    console.log('✅ alertReviewService self-check passed all assertions.');
  } finally {
    if (prevMode === undefined) delete process.env.ALERT_DELIVERY_MODE;
    else process.env.ALERT_DELIVERY_MODE = prevMode;

    if (prevReview === undefined) delete process.env.ALERT_REVIEW_EMAIL;
    else process.env.ALERT_REVIEW_EMAIL = prevReview;

    if (prevFallback === undefined) delete process.env.ALERT_EMAIL_TO;
    else process.env.ALERT_EMAIL_TO = prevFallback;
  }
}

runSelfCheck();
