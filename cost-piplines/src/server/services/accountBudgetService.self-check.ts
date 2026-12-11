import assert from 'node:assert/strict';
import {
  buildAccountBudgetEmailContent,
  buildSyncedAzureEvaluations,
  computeBudgetEvaluation,
  shouldSendThresholdAlert,
  type StoredAccountBudget,
  type SyncedAzureBudgetRow,
} from './accountBudgetService.ts';
import type { AzureSubscriptionOwnerEntry } from './accountOwnershipService.ts';

function runSelfCheck() {
  const now = new Date('2026-12-03T09:00:00Z');

  // 1. Threshold progression & monthly deduplication
  assert.equal(computeBudgetEvaluation(49, 100).thresholdCrossed, null);
  assert.equal(computeBudgetEvaluation(50, 100).thresholdCrossed, '50%');
  assert.equal(computeBudgetEvaluation(75, 100).thresholdCrossed, '75%');
  assert.equal(computeBudgetEvaluation(100, 100).thresholdCrossed, '100%');
  assert.equal(computeBudgetEvaluation(105, 100).thresholdCrossed, 'OVER_BUDGET');

  assert.equal(shouldSendThresholdAlert('50%', '2026-12', null, null), true);
  assert.equal(shouldSendThresholdAlert('50%', '2026-12', '50%', '2026-12'), false);
  assert.equal(shouldSendThresholdAlert('75%', '2026-12', '50%', '2026-12'), true);
  assert.equal(shouldSendThresholdAlert('50%', '2027-01', '75%', '2026-12'), true);

  // 2. Synced Azure ARM evaluation rules
  const manualAzureBudgets: StoredAccountBudget[] = [
    {
      id: 101,
      cloudProvider: 'azure',
      accountId: '/subscriptions/sub-manual',
      accountName: 'Manual Covered Sub',
      parentAccountId: 'azure-root',
      monthlyBudget: 100000,
      billingCurrency: 'INR',
      alertEmail: 'manual-owner@coforge.com',
      alertEmails: ['manual-owner@coforge.com'],
      contactName: 'Manual Owner',
      isActive: true,
      lastNotifiedThreshold: null,
      lastNotifiedMonth: null,
      lastNotifiedAt: null,
      lastManualEmailAt: null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    },
  ];

  const syncedBudgets: SyncedAzureBudgetRow[] = [
    // Should be SKIPPED because manual budget already covers sub-manual at SUBSCRIPTION scope
    {
      id: 1,
      subscriptionId: 'SUB-MANUAL',
      subscriptionName: 'Manual Covered Sub',
      budgetName: 'sub-arm-budget',
      budgetResourceId: '/subscriptions/sub-manual/providers/microsoft.consumption/budgets/sub-arm-budget',
      scopeType: 'SUBSCRIPTION',
      resourceGroup: null,
      category: 'Cost',
      amount: 100000,
      azureCurrentSpend: 90000,
      currency: 'INR',
      timeGrain: 'Monthly',
      endDate: '2027-01-01T00:00:00Z',
      contactEmails: '["arm-sub@coforge.com"]',
      status: 'BUDGETED',
      lastSyncedAt: '2026-12-03T06:00:00Z',
    },
    // Should STILL BE EVALUATED using FOCUS rgSpendMap (ignoring stale azureCurrentSpend)
    {
      id: 2,
      subscriptionId: 'sub-manual',
      subscriptionName: 'Manual Covered Sub',
      budgetName: 'rg-arm-budget',
      budgetResourceId: '/subscriptions/sub-manual/resourcegroups/rg-ai/providers/microsoft.consumption/budgets/rg-arm-budget',
      scopeType: 'RESOURCE_GROUP',
      resourceGroup: 'RG-AI',
      category: 'Cost',
      amount: 50000,
      azureCurrentSpend: 99999,
      currency: 'INR',
      timeGrain: 'Monthly',
      endDate: '2027-01-01T00:00:00Z',
      contactEmails: '["rg-arm@coforge.com"]',
      status: 'BUDGETED',
      lastSyncedAt: '2026-12-03T06:00:00Z',
    },
    // Should use FOCUS spend & normalized Annual->Monthly limit (120000 / 12 = 10000) even in same month
    {
      id: 3,
      subscriptionId: 'sub-annual',
      subscriptionName: 'Annual Sub',
      budgetName: 'annual-cap',
      budgetResourceId: '/subscriptions/sub-annual/providers/microsoft.consumption/budgets/annual-cap',
      scopeType: 'SUBSCRIPTION',
      resourceGroup: null,
      category: 'Cost',
      amount: 120000,
      azureCurrentSpend: 5000, // stale from 2026-12, ignored in favor of FOCUS DB
      currency: 'INR',
      timeGrain: 'Annually',
      endDate: '2027-01-01T00:00:00Z',
      contactEmails: null,
      status: 'BUDGETED',
      lastSyncedAt: '2026-12-03T06:00:00Z',
    },
    // Cross-tenant / empty owner -> Tier 5 fallback banner (uses FOCUS subSpendMap)
    {
      id: 4,
      subscriptionId: 'sub-cross',
      subscriptionName: 'Cross Tenant Sub',
      budgetName: 'cross-cap',
      budgetResourceId: '/subscriptions/sub-cross/providers/microsoft.consumption/budgets/cross-cap',
      scopeType: 'SUBSCRIPTION',
      resourceGroup: null,
      category: 'Cost',
      amount: 10000,
      azureCurrentSpend: 100,
      currency: 'INR',
      timeGrain: 'Monthly',
      endDate: '2027-01-01T00:00:00Z',
      contactEmails: null,
      status: 'BUDGETED',
      lastSyncedAt: '2026-12-03T06:00:00Z',
    },
    // Inactive / expired / Usage -> ignored
    {
      id: 5,
      subscriptionId: 'sub-ignored-usage',
      subscriptionName: 'Usage Only',
      budgetName: 'usage-cap',
      budgetResourceId: 'usage-cap',
      scopeType: 'SUBSCRIPTION',
      resourceGroup: null,
      category: 'Usage',
      amount: 1000,
      azureCurrentSpend: 5000,
      currency: 'INR',
      timeGrain: 'Monthly',
      endDate: '2027-01-01T00:00:00Z',
      contactEmails: '["u@coforge.com"]',
      status: 'BUDGETED',
      lastSyncedAt: '2026-12-03T06:00:00Z',
    },
    {
      id: 6,
      subscriptionId: 'sub-ignored-expired',
      subscriptionName: 'Expired',
      budgetName: 'expired-cap',
      budgetResourceId: 'expired-cap',
      scopeType: 'SUBSCRIPTION',
      resourceGroup: null,
      category: 'Cost',
      amount: 1000,
      azureCurrentSpend: 5000,
      currency: 'INR',
      timeGrain: 'Monthly',
      endDate: '2026-10-01T00:00:00Z',
      contactEmails: '["e@coforge.com"]',
      status: 'BUDGETED',
      lastSyncedAt: '2026-12-03T06:00:00Z',
    },
    // Dec 3 MS_Fabric regression: stale Nov azureCurrentSpend (93.5%) must NOT trigger when FOCUS is 83.3 INR ($0.98)
    {
      id: 7,
      subscriptionId: '/subscriptions/f4a93de3-431e-41c7-a854-adf5ba7e9f9d',
      subscriptionName: 'MS_Fabric',
      budgetName: 'monthly-cap-peak-avg',
      budgetResourceId: '/subscriptions/f4a93de3-431e-41c7-a854-adf5ba7e9f9d/providers/microsoft.consumption/budgets/monthly-cap-peak-avg',
      scopeType: 'SUBSCRIPTION',
      resourceGroup: null,
      category: 'Cost',
      amount: 501029.1,
      azureCurrentSpend: 468477.5,
      currency: 'INR',
      timeGrain: 'Monthly',
      endDate: '2027-01-01T00:00:00Z',
      contactEmails: '["sharad.jain@coforge.com"]',
      status: 'BUDGETED',
      lastSyncedAt: '2026-12-03T06:00:00Z',
    },
    // GUID key matching when subscriptionName differs or was renamed
    {
      id: 8,
      subscriptionId: '/subscriptions/guid-only-sub',
      subscriptionName: 'Renamed Sub',
      budgetName: 'guid-cap',
      budgetResourceId: '/subscriptions/guid-only-sub/providers/microsoft.consumption/budgets/guid-cap',
      scopeType: 'SUBSCRIPTION',
      resourceGroup: null,
      category: 'Cost',
      amount: 10000,
      azureCurrentSpend: 99999,
      currency: 'INR',
      timeGrain: 'Monthly',
      endDate: '2027-01-01T00:00:00Z',
      contactEmails: '["guid-owner@coforge.com"]',
      status: 'BUDGETED',
      lastSyncedAt: '2026-12-03T06:00:00Z',
    },
  ];

  const ownerDirectory = new Map<string, AzureSubscriptionOwnerEntry>([
    [
      'sub-manual',
      {
        subscriptionId: 'sub-manual',
        subscriptionName: 'Manual Covered Sub',
        subTagEmails: ['sub-tag@coforge.com'],
        rgTagEmailsByRg: new Map([['rg-ai', ['rg-tag@coforge.com']]]),
        rbacSubOwnerEmails: ['rbac-should-not-merge@coforge.com'],
        rbacRgOwnerEmailsByRg: new Map(),
      },
    ],
    [
      'sub-annual',
      {
        subscriptionId: 'sub-annual',
        subscriptionName: 'Annual Sub',
        subTagEmails: [],
        rgTagEmailsByRg: new Map(),
        rbacSubOwnerEmails: ['annual-rbac@coforge.com'],
        rbacRgOwnerEmailsByRg: new Map(),
      },
    ],
  ]);

  // Same-month evaluation (2026-12) — strictly uses FOCUS DB maps, ignoring stale azureCurrentSpend
  const decEvaluations = buildSyncedAzureEvaluations({
    syncedBudgets,
    manualAzureBudgets,
    subSpendMap: new Map([
      ['annual sub', 8000],
      ['cross tenant sub', 11000],
      ['ms_fabric', 83.3],
      ['guid-only-sub', 6000],
    ]),
    rgSpendMap: new Map([['manual covered sub|rg-ai', 42000]]),
    effectiveMonth: '2026-12',
    ownerDirectory,
    fallbackEmails: ['finops-backup@coforge.com'],
    now,
  });

  // id=1 skipped (manual sub override), id=5/6 ignored -> id=4 (110%), id=2 (84%), id=3 (80%), id=8 (60%), id=7 (0%)
  assert.equal(decEvaluations.length, 5);

  const crossItem = decEvaluations.find((e) => e.id === 4)!;
  assert.equal(crossItem.status, 'OVER_BUDGET');
  assert.equal(crossItem.percentUsed, 110);
  assert.equal(crossItem.usedFallbackEmail, true);
  assert.deepEqual(crossItem.alertEmails, ['finops-backup@coforge.com']);

  const rgItem = decEvaluations.find((e) => e.id === 2)!;
  assert.equal(rgItem.scopeType, 'RESOURCE_GROUP');
  assert.equal(rgItem.resourceGroup, 'RG-AI');
  assert.equal(rgItem.currentSpend, 42000); // uses FOCUS rgSpendMap, ignoring stale azureCurrentSpend (99999)
  assert.equal(rgItem.percentUsed, 84);
  assert.equal(rgItem.thresholdCrossed, '75%');
  assert.deepEqual(rgItem.alertEmails, [
    'manual-owner@coforge.com',
    'rg-arm@coforge.com',
    'rg-tag@coforge.com',
    'sub-tag@coforge.com',
  ]);
  assert.ok(!rgItem.alertEmails.includes('rbac-should-not-merge@coforge.com'));

  const annualItem = decEvaluations.find((e) => e.id === 3)!;
  // Always uses FOCUS spend (8000) against monthly-normalized limit (120000 / 12 = 10000) = 80%
  assert.equal(annualItem.currentSpend, 8000);
  assert.equal(annualItem.monthlyBudget, 10000);
  assert.equal(annualItem.percentUsed, 80);
  assert.equal(annualItem.thresholdCrossed, '75%');
  assert.deepEqual(annualItem.alertEmails, ['annual-rbac@coforge.com']);

  const msFabricItem = decEvaluations.find((e) => e.id === 7)!;
  assert.equal(msFabricItem.currentSpend, 83.3);
  assert.equal(msFabricItem.status, 'NORMAL');
  assert.equal(msFabricItem.thresholdCrossed, null);

  const guidItem = decEvaluations.find((e) => e.id === 8)!;
  assert.equal(guidItem.currentSpend, 6000);
  assert.equal(guidItem.percentUsed, 60);
  assert.equal(guidItem.thresholdCrossed, '50%');

  // Historical-month evaluation (2026-11) -> falls back to FOCUS spend & normalized Annual->Monthly cap (10,000)
  const novEvaluations = buildSyncedAzureEvaluations({
    syncedBudgets,
    manualAzureBudgets,
    subSpendMap: new Map([['annual sub', 8000]]),
    rgSpendMap: new Map([['manual covered sub|rg-ai', 40000]]),
    effectiveMonth: '2026-11',
    ownerDirectory,
    fallbackEmails: ['finops-backup@coforge.com'],
    now,
  });
  const novAnnual = novEvaluations.find((e) => e.id === 3)!;
  assert.equal(novAnnual.currentSpend, 8000);
  assert.equal(novAnnual.monthlyBudget, 10000);
  assert.equal(novAnnual.percentUsed, 80);
  assert.equal(novAnnual.thresholdCrossed, '75%');

  // 3. Email rendering for Azure ARM budget & Fallback banner
  const rgMail = buildAccountBudgetEmailContent(rgItem, 'threshold');
  assert.ok(rgMail.subject.includes('Azure Budget "rg-arm-budget" (RG: RG-AI)'));
  assert.ok(rgMail.html.includes('Azure ARM Budget (Monthly)'));
  assert.ok(rgMail.html.includes('RG: RG-AI'));
  assert.ok(!rgMail.html.includes('Fallback Routing'));

  const fallbackMail = buildAccountBudgetEmailContent(crossItem, 'threshold');
  assert.ok(fallbackMail.html.includes('Fallback Routing'));
  assert.ok(fallbackMail.text.includes('Fallback Routing'));

  console.log('✅ accountBudgetService self-check passed all assertions.');
}

runSelfCheck();
