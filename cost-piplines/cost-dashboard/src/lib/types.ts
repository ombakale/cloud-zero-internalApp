export interface MonthTotal {
    Month: string;
    "Total Cost": number;
}
export interface MomChange {
    Month: string;
    "Total Cost": number;
    "Previous Month Cost": number | string;
    "MoM % Change": number | string;
}
export interface LinkedAccountCost {
    "Linked Account": string;
    Cost: number;
}
export interface LinkedAccountCostWide {
    "Linked Account": string;
    [month: string]: string | number;
}
export interface ServiceCost {
    Service: string;
    Cost: number;
}
export interface TopService {
    Service: string;
    "Total Cost": number;
}
export interface RecurringRow {
    Service: string;
    "Months Active": number;
    "Total Months": number;
    "Active %": number;
    Classification: string;
}
export interface CategoryCost {
    Month: string;
    Category: string;
    Cost: number;
}
export interface AnomalyRow {
    Month: string;
    "Total Cost": number;
    "Rolling Avg (3mo)": number;
    "Is Anomaly": boolean;
}
export interface ForecastRow {
    Method: string;
    "Forecasted Total Cost": number;
}
export interface VolatilityRow {
    Service: string;
    Mean: number;
    "Std Dev": number;
    "Coefficient of Variation %": number;
}

// ---------------------------------------------------------------------
// Azure dashboard types - mirror the columns written by
// azure_dashboard_pipeline.js into public/data/azure/*.csv
// ---------------------------------------------------------------------
export interface AzureKpiMonth {
    Month: string;
    "Total Cost": number;
    "Top Customer": string;
    "Top Customer Cost": number;
    "Top Product": string;
    "Top Product Cost": number;
    Subscriptions: number;
    "Previous Month Cost": number | string;
    "MoM % Change": number | string;
}
export interface AzureMonthlyTotal {
    Month: string;
    "Total Cost": number;
}
export interface AzureCategoryCost {
    Month: string;
    Category: string;
    Cost: number;
}
export interface AzureProductCost {
    Month: string;
    Product: string;
    Cost: number;
}
export interface AzureCustomerCost {
    Month: string;
    Customer: string;
    Cost: number;
}
export interface AzureTopMeter {
    Month: string;
    Meter: string;
    Product: string;
    Category: string;
    Cost: number;
}
export interface AzureChargeTypeCost {
    Month: string;
    ChargeType: string;
    Cost: number;
}
export interface AzureMomChange {
    Month: string;
    "Total Cost": number;
    "Previous Month Cost": number | string;
    "MoM % Change": number | string;
}

// ---------------------------------------------------------------------
// AWS Governance & Budgets types
// ---------------------------------------------------------------------
export interface SuspendedChargingAccount {
    linkedAccountId: string;
    accountName: string;
    status: string;
    email?: string | null;
    ownerName?: string | null;
    totalSpend: number;
    latestMonthSpend: number;
    lastChargedMonth: string;
    monthlyBreakdown: Array<{ month: string; cost: number }>;
}

export interface GovernanceSummary {
    totalAccounts: number;
    activeAccounts: number;
    suspendedAccounts: number;
    accountsWithBudget: number;
    accountsWithNoBudget: number;
    budgetCoveragePct: number;
    selectedMonth: string;
    activeSpendTotal: number;
    spendUnderBudget: number;
    spendWithNoBudget: number;
    shareSpendUncoveredPct: number;
    sumBudgetLimits: number;
    suspendedAccountsChargingCount: number;
    suspendedAccountsSpendTotal: number;
    suspendedPeriodLabel: string;
    suspendedChargingAccounts?: SuspendedChargingAccount[];
    newAccountsCurrentWeekCount?: number;
    currentWeekLabel?: string;
}

export interface UnbudgetedAccountRow {
    "Account Name": string;
    "Account ID": string;
    Status: string;
    "Current Month Spend": number;
    "Previous Month Spend": number;
    "MoM Change %": number | string;
    "Top Cost Driver": string;
}

export interface BudgetOverviewRow {
    "Budget Name": string;
    "Limit"?: number;
    "Budget Limit"?: number;
    "Current Used"?: number;
    "Current Spend"?: number;
    "Forecasted Spend": number | string;
    "Current vs Budget %": number;
    "Threshold Status": string;
    "Health Status": string;
}

