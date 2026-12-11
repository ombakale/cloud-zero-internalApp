import { useState, useEffect, useMemo } from "react";
import { Link } from "react-router-dom";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useCsv } from "@/lib/useCsv";
import type { MomChange, BudgetOverviewRow, GovernanceSummary, UnbudgetedAccountRow } from "@/lib/types";
import {
    ArrowUpRight,
    ArrowDownRight,
    DollarSign,
    Calendar,
    TrendingUp,
    Wallet,
    ShieldCheck,
    Building2,
    PieChart,
    AlertTriangle,
    X,
    ExternalLink,
} from "lucide-react";

const fmt = (n: number) =>
    `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtInt = (n: number) =>
    `$${Math.round(n).toLocaleString()}`;

const formatMonthName = (mStr: string) => {
    if (!mStr || typeof mStr !== "string") return "Current Month";
    const parts = mStr.split("-");
    if (parts.length < 2) return mStr;
    const [year, month] = parts;
    const date = new Date(Number(year), Number(month) - 1, 1);
    if (isNaN(date.getTime())) return mStr;
    return date.toLocaleString("default", { month: "long" });
};

interface KpiCardsProps {
    selectedMonth: string;
    basePath?: string;
}

export function KpiCards({ selectedMonth, basePath = "/data" }: KpiCardsProps) {
    const { data: mom } = useCsv<MomChange>(`${basePath}/mom_change.csv`);
    const { data: budgets } = useCsv<BudgetOverviewRow>(`${basePath}/budgets_overview.csv`);
    const { data: unbudgetedAccounts } = useCsv<UnbudgetedAccountRow>(
        selectedMonth
            ? `${basePath}/unbudgeted_accounts.csv?month=${encodeURIComponent(selectedMonth)}`
            : `${basePath}/unbudgeted_accounts.csv`
    );

    const [summary, setSummary] = useState<GovernanceSummary | null>(null);
    const [showSuspendedModal, setShowSuspendedModal] = useState(false);

    useEffect(() => {
        if (!showSuspendedModal) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") setShowSuspendedModal(false);
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [showSuspendedModal]);

    const currentAccount = useMemo(() => {
        const match = basePath.match(/accounts\/([^/]+)/);
        return match ? match[1] : "account-1";
    }, [basePath]);

    useEffect(() => {
        let active = true;
        let account = currentAccount;

        const monthParam = selectedMonth ? `&month=${encodeURIComponent(selectedMonth)}` : "";
        const apiUrl = `/api/aws/dataset/governance_summary?account=${encodeURIComponent(account)}${monthParam}`;

        fetch(apiUrl)
            .then((res) => {
                if (res.ok) return res.json();
                throw new Error(`API error ${res.status}`);
            })
            .then((data) => {
                if (!active) return;
                if (data) {
                    const item = Array.isArray(data) ? data[0] : data;
                    setSummary(item);
                }
            })
            .catch(() => {
                fetch(`${basePath}/governance_summary.json`)
                    .then((res) => (res.ok ? res.json() : null))
                    .then((data) => {
                        if (active && data) setSummary(data);
                    })
                    .catch(() => {
                        if (active) setSummary(null);
                    });
            });

        return () => {
            active = false;
        };
    }, [basePath, selectedMonth]);

    const activeRow = useMemo(() => {
        if (!mom || mom.length === 0) return null;
        if (!selectedMonth) return mom[mom.length - 1];
        return mom.find((x) => x && x.Month === selectedMonth) || mom[mom.length - 1];
    }, [mom, selectedMonth]);

    const totalBudget = useMemo(() => {
        if (summary?.sumBudgetLimits) return summary.sumBudgetLimits;
        if (!budgets || budgets.length === 0) return 0;
        const perAccount = budgets.filter((b) => !/^org[-_\s]?total/i.test(String(b?.["Budget Name"] || "").trim()));
        const source = perAccount.length > 0 ? perAccount : budgets;
        return source.reduce(
            (sum, b) => sum + Number(b?.Limit ?? b?.["Budget Limit"] ?? 0),
            0
        );
    }, [budgets, summary]);

    const currentTotal = summary?.activeSpendTotal ?? (Number(activeRow?.["Total Cost"]) || 0);
    const prevTotal = Number(activeRow?.["Previous Month Cost"]) || 0;
    const pctChange = Number(activeRow?.["MoM % Change"]) || 0;
    const isUp = pctChange >= 0;

    const monthLabel = selectedMonth ? formatMonthName(selectedMonth) : "Current Month";

    // Summary calculations
    const totalAccounts = summary ? summary.totalAccounts : unbudgetedAccounts.length || 0;
    const activeAccounts = summary ? summary.activeAccounts : totalAccounts;
    const suspendedAccounts = summary ? summary.suspendedAccounts : 0;
    const coveragePct = summary ? summary.budgetCoveragePct : 0;
    const accountsWithBudget = summary ? summary.accountsWithBudget : 0;
    const accountsWithNoBudget = summary ? summary.accountsWithNoBudget : 0;
    const activeBudgetsCount = budgets ? budgets.length : 0;
    const shareUncovered = summary ? summary.shareSpendUncoveredPct : 0;
    const suspendedChargingCount = summary ? summary.suspendedAccountsChargingCount : 0;
    const suspendedSpendTotal = summary ? summary.suspendedAccountsSpendTotal : 0;
    const suspendedPeriodLabel = summary?.suspendedPeriodLabel || "Historical Total";

    return (
        <div className="space-y-4">
            {/* AWS Organization & Budget Governance Top Banner */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-muted/30 pb-3">
                <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-lg bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
                        <ShieldCheck className="h-5 w-5" />
                    </div>
                    <div>
                        <h2 className="text-xl font-bold tracking-tight text-foreground">
                            AWS Organization & Budget Governance
                        </h2>
                        <p className="text-xs text-muted-foreground">
                            Account inventory, budget enforcement, and unbudgeted financial exposure
                        </p>
                    </div>
                </div>
                <div className="flex items-center gap-2">
                    <Badge variant="outline" className="text-xs font-semibold px-2.5 py-1 bg-background/50">
                        Reporting Period: {monthLabel}
                    </Badge>
                </div>
            </div>

            {/* Merged Unified Top Metric Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7 gap-4">
                {/* 1. Org Accounts */}
                <Link
                    to={`/linked-accounts?account=${encodeURIComponent(currentAccount)}${selectedMonth ? `&month=${encodeURIComponent(selectedMonth)}` : ""}`}
                    className="block group"
                    title="View Linked Accounts Inventory"
                >
                    <Card className="border border-border/80 bg-card p-4 rounded-2xl shadow-xs transition-all group-hover:border-indigo-500/50 group-hover:shadow-md flex flex-col justify-between h-full cursor-pointer">
                        <div>
                            <div className="flex items-center justify-between">
                                <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
                                    Org Accounts
                                </p>
                                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-400 group-hover:bg-indigo-100 dark:group-hover:bg-indigo-900/60 transition-colors">
                                    <Building2 className="h-4 w-4" />
                                </div>
                            </div>
                            <h3 className="mt-2 text-2xl font-extrabold text-foreground tracking-tight tabular-nums">
                                {totalAccounts || "—"}
                            </h3>
                        </div>
                        <div className="mt-2.5 flex items-center justify-between text-[11px] border-t border-slate-100  pt-2 text-muted-foreground">
                            <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                {activeAccounts} active
                            </span>
                            <span className="text-slate-500">
                                {suspendedAccounts} closed
                            </span>
                        </div>
                    </Card>
                </Link>

                {/* 2. Budget Coverage */}
                <Card className="border border-border/80 bg-card p-4 rounded-2xl shadow-xs transition-all hover:border-indigo-500/30 hover:shadow-md flex flex-col justify-between">
                    <div>
                        <div className="flex items-center justify-between">
                            <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                                Budget Coverage
                            </p>
                            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400">
                                <PieChart className="h-4 w-4" />
                            </div>
                        </div>
                        <div className="mt-2 flex items-baseline gap-1.5">
                            <h3 className="text-2xl font-extrabold text-foreground tracking-tight tabular-nums">
                                {coveragePct}%
                            </h3>
                            <span className="text-[11px] text-muted-foreground font-medium">
                                {accountsWithBudget}/{activeAccounts}
                            </span>
                        </div>
                    </div>
                    <div className="mt-2.5 flex items-center justify-between text-[11px] border-t border-slate-100  pt-2">
                        <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                            {accountsWithBudget} with budget
                        </span>
                        <span className="text-amber-600 dark:text-amber-400 font-medium">
                            {accountsWithNoBudget} no budget
                        </span>
                    </div>
                </Card>

                {/* 3. Current Month Spend */}
                <Card className="border border-border/80 bg-card p-4 rounded-2xl shadow-xs transition-all hover:border-indigo-500/30 hover:shadow-md flex flex-col justify-between">
                    <div>
                        <div className="flex items-center justify-between">
                            <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider truncate" title={`${monthLabel.toUpperCase()} SPEND`}>
                                {monthLabel.toUpperCase()} SPEND
                            </p>
                            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-400">
                                <DollarSign className="h-4 w-4" />
                            </div>
                        </div>
                        <h3 className="mt-2 text-2xl font-extrabold text-foreground tracking-tight">
                            {fmt(currentTotal)}
                        </h3>
                    </div>
                    <div className="mt-2.5 flex items-center justify-between text-[11px] border-t border-slate-100  pt-2">
                        {summary ? (
                            <>
                                <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                                    {fmtInt(summary.spendUnderBudget)} under
                                </span>
                                <span className="text-rose-600 dark:text-rose-400 font-medium">
                                    {fmtInt(summary.spendWithNoBudget)} unbudg.
                                </span>
                            </>
                        ) : (
                            <span className="text-muted-foreground">Total AWS pro-rated</span>
                        )}
                    </div>
                </Card>

                {/* 4. Total Budget */}
                <Card className="border border-border/80 bg-card p-4 rounded-2xl shadow-xs transition-all hover:border-indigo-500/30 hover:shadow-md flex flex-col justify-between">
                    <div>
                        <div className="flex items-center justify-between">
                            <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                                Total Budget
                            </p>
                            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-50 text-violet-600 dark:bg-violet-950/50 dark:text-violet-400">
                                <Wallet className="h-4 w-4" />
                            </div>
                        </div>
                        <h3 className="mt-2 text-2xl font-extrabold text-foreground tracking-tight">
                            {fmt(totalBudget)}
                        </h3>
                    </div>
                    <div className="mt-2.5 flex items-center justify-between text-[11px] border-t border-slate-100  pt-2">
                        <span className="text-muted-foreground truncate">
                            {activeBudgetsCount ? `${activeBudgetsCount} active` : "Limits in force"}
                        </span>
                        <span className="text-rose-600 dark:text-rose-400 font-semibold shrink-0">
                            Uncov: {shareUncovered}%
                        </span>
                    </div>
                </Card>

                {/* 5. Previous Period Spend */}
                <Card className="border border-border/80 bg-card p-4 rounded-2xl shadow-xs transition-all hover:border-indigo-500/30 hover:shadow-md flex flex-col justify-between">
                    <div>
                        <div className="flex items-center justify-between">
                            <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider truncate" title="PREVIOUS PERIOD">
                                PREVIOUS PERIOD
                            </p>
                            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-600  ">
                                <Calendar className="h-4 w-4" />
                            </div>
                        </div>
                        <h3 className="mt-2 text-2xl font-extrabold text-foreground tracking-tight">
                            {prevTotal ? fmt(prevTotal) : "—"}
                        </h3>
                    </div>
                    <div className="mt-2.5 flex items-center justify-between text-[11px] border-t border-slate-100  pt-2 text-muted-foreground">
                        <span>Prior month total</span>
                    </div>
                </Card>

                {/* 6. MoM Variance */}
                <Card className="border border-border/80 bg-card p-4 rounded-2xl shadow-xs transition-all hover:border-indigo-500/30 hover:shadow-md flex flex-col justify-between">
                    <div>
                        <div className="flex items-center justify-between">
                            <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                                MOM VARIANCE
                            </p>
                            <div className={`flex h-8 w-8 items-center justify-center rounded-lg ${isUp ? "bg-rose-50 text-rose-600 dark:bg-rose-950/30 dark:text-rose-400" : "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/30 dark:text-emerald-400"}`}>
                                <TrendingUp className="h-4 w-4" />
                            </div>
                        </div>
                        <h3 className={`mt-2 text-2xl font-extrabold tracking-tight flex items-center gap-1 ${isUp ? "text-rose-600 dark:text-rose-500" : "text-emerald-600 dark:text-emerald-500"}`}>
                            {activeRow && activeRow["MoM % Change"] !== undefined && activeRow["MoM % Change"] !== null && activeRow["MoM % Change"] !== "" ? (
                                <>
                                    {isUp ? <ArrowUpRight className="h-5 w-5" /> : <ArrowDownRight className="h-5 w-5" />}
                                    {Math.abs(pctChange).toFixed(1)}%
                                </>
                            ) : (
                                "—"
                            )}
                        </h3>
                    </div>
                    <div className="mt-2.5 flex items-center justify-between text-[11px] border-t border-slate-100  pt-2 text-muted-foreground">
                        <span>{isUp ? "Increased vs prior" : "Decreased vs prior"}</span>
                    </div>
                </Card>

                {/* 7. Suspended Accounts Leakage (Clickable -> opens charging accounts modal) */}
                <button
                    type="button"
                    onClick={() => setShowSuspendedModal(true)}
                    className="block group text-left w-full h-full cursor-pointer focus:outline-none"
                    title="Click to view suspended accounts with charges"
                >
                    <Card className="border border-border bg-white p-4 rounded-xl shadow-xs transition-all group-hover:border-amber-400 dark:group-hover:border-amber-500 group-hover:shadow-sm flex flex-col justify-between h-full">
                        <div>
                            <div className="flex items-center justify-between">
                                <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider truncate group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors" title="SUSPENDED LEAKAGE">
                                    SUSPENDED LEAKAGE
                                </p>
                                <div className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${suspendedChargingCount > 0 ? "bg-amber-50 text-amber-600 dark:bg-amber-950/30 dark:text-amber-400 group-hover:bg-amber-100 dark:group-hover:bg-amber-900/50" : "bg-slate-100 text-slate-500  "}`}>
                                    <AlertTriangle className="h-4 w-4" />
                                </div>
                            </div>
                            <div className="mt-2 flex items-baseline gap-1.5">
                                <h3 className={`text-2xl font-extrabold tracking-tight ${suspendedChargingCount > 0 ? "text-amber-600 dark:text-amber-400" : "text-foreground"}`}>
                                    {suspendedChargingCount}
                                </h3>
                                <span className="text-[11px] text-muted-foreground font-medium">
                                    still charging
                                </span>
                                {suspendedChargingCount > 0 && (
                                    <ArrowUpRight className="h-3.5 w-3.5 text-amber-500 ml-auto opacity-70 group-hover:opacity-100 transition-opacity" />
                                )}
                            </div>
                        </div>
                        <div className="mt-2.5 flex items-center justify-between text-[11px] border-t border-slate-100  pt-2 text-muted-foreground">
                            <span className="truncate">{suspendedPeriodLabel}:</span>
                            <span className="font-bold text-rose-600 dark:text-rose-400 shrink-0">
                                {fmt(suspendedSpendTotal)}
                            </span>
                        </div>
                    </Card>
                </button>
            </div>

            {/* Suspended Leakage Accounts Breakdown Modal */}
            {showSuspendedModal && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-black/60 backdrop-blur-xs"
                    onClick={() => setShowSuspendedModal(false)}
                >
                    <div
                        className="relative w-full max-w-3xl max-h-[85vh] bg-white border border-border rounded-2xl shadow-2xl flex flex-col overflow-hidden text-slate-900 "
                        onClick={(e) => e.stopPropagation()}
                    >
                        {/* Modal Header */}
                        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-border bg-amber-50/60 dark:bg-amber-950/20">
                            <div className="flex items-start gap-3">
                                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-100 dark:bg-amber-900/50 text-amber-600 dark:text-amber-400">
                                    <AlertTriangle className="h-5 w-5" />
                                </div>
                                <div>
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <h3 className="text-base font-bold text-foreground">
                                            Suspended Accounts with Charges
                                        </h3>
                                        <Badge variant="outline" className="text-[11px] font-semibold bg-amber-100/70 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-800">
                                            {suspendedChargingCount} {suspendedChargingCount === 1 ? "account" : "accounts"}
                                        </Badge>
                                    </div>
                                    <p className="text-xs text-muted-foreground mt-0.5">
                                        {suspendedPeriodLabel} — Combined spend:{" "}
                                        <span className="font-bold text-rose-600 dark:text-rose-400">
                                            {fmt(suspendedSpendTotal)}
                                        </span>
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setShowSuspendedModal(false)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                                aria-label="Close modal"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>

                        {/* Explanation Banner */}
                        <div className="px-6 py-2.5 bg-slate-50  border-b border-border text-[11px] text-slate-600 ">
                            Accounts listed below are currently <strong className="text-rose-600 dark:text-rose-400">SUSPENDED</strong> in AWS Organizations but recorded billing activity during the {suspendedPeriodLabel.replace(/\s*Total$/i, "")} window (either usage prior to closure or trailing post-closure charges).
                        </div>

                        {/* Accounts List */}
                        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-3">
                            {summary?.suspendedChargingAccounts && summary.suspendedChargingAccounts.length > 0 ? (
                                summary.suspendedChargingAccounts.map((acc) => (
                                    <div
                                        key={acc.linkedAccountId}
                                        className="rounded-xl border border-border bg-slate-50/50 /30 p-4 hover:border-amber-300 dark:hover:border-amber-700 transition-colors"
                                    >
                                        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-2 flex-wrap">
                                                    <Link
                                                        to={`/linked-accounts/${encodeURIComponent(acc.linkedAccountId)}?account=${encodeURIComponent(currentAccount)}${selectedMonth ? `&month=${encodeURIComponent(selectedMonth)}` : ""}`}
                                                        onClick={() => setShowSuspendedModal(false)}
                                                        className="text-sm font-bold text-foreground hover:text-indigo-600 dark:hover:text-indigo-400 hover:underline inline-flex items-center gap-1"
                                                    >
                                                        <span>{acc.accountName}</span>
                                                        <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-70" />
                                                    </Link>
                                                    <Badge variant="outline" className="text-[10px] font-semibold bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800">
                                                        {acc.status}
                                                    </Badge>
                                                </div>
                                                <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground flex-wrap">
                                                    <span className="font-mono">{acc.linkedAccountId}</span>
                                                    {acc.email && (
                                                        <>
                                                            <span>•</span>
                                                            <span className="truncate">{acc.email}</span>
                                                        </>
                                                    )}
                                                    <span>•</span>
                                                    <span>
                                                        Last charged: <strong className="text-slate-700 ">{acc.lastChargedMonth}</strong>
                                                    </span>
                                                </div>
                                            </div>

                                            <div className="text-left sm:text-right shrink-0">
                                                <div className="text-base font-extrabold text-rose-600 dark:text-rose-400">
                                                    {fmt(acc.totalSpend)}
                                                </div>
                                                <div className="text-[11px] text-muted-foreground">
                                                    {monthLabel}:{" "}
                                                    <span className={acc.latestMonthSpend > 0 ? "font-semibold text-amber-600 dark:text-amber-400" : "font-medium"}>
                                                        {fmt(acc.latestMonthSpend)}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>

                                        {/* Month-by-Month Breakdown Pills */}
                                        {acc.monthlyBreakdown && acc.monthlyBreakdown.length > 0 && (
                                            <div className="mt-3 pt-2.5 border-t border-slate-200/70  flex flex-wrap items-center gap-1.5">
                                                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mr-1">
                                                    Monthly charges:
                                                </span>
                                                {acc.monthlyBreakdown.map((m) => (
                                                    <span
                                                        key={m.month}
                                                        className="inline-flex items-center gap-1 rounded-md bg-white border border-slate-200  px-2 py-0.5 text-[11px]"
                                                    >
                                                        <span className="font-mono text-muted-foreground">{m.month}</span>
                                                        <span className="font-semibold text-slate-800 ">{fmt(m.cost)}</span>
                                                    </span>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                ))
                            ) : (
                                <div className="py-10 text-center text-sm text-muted-foreground">
                                    No suspended accounts with charges found for this period.
                                </div>
                            )}
                        </div>

                        {/* Modal Footer */}
                        <div className="flex items-center justify-between gap-3 px-6 py-3.5 border-t border-border bg-slate-50/70 ">
                            <Link
                                to={`/linked-accounts?account=${encodeURIComponent(currentAccount)}&status=SUSPENDED${selectedMonth ? `&month=${encodeURIComponent(selectedMonth)}` : ""}`}
                                onClick={() => setShowSuspendedModal(false)}
                                className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                            >
                                <span>Open Suspended Accounts Inventory</span>
                                <ArrowUpRight className="h-3.5 w-3.5" />
                            </Link>
                            <button
                                type="button"
                                onClick={() => setShowSuspendedModal(false)}
                                className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-200/80  text-slate-700  hover:bg-slate-300/80 dark:hover:bg-slate-700 transition-colors cursor-pointer"
                            >
                                Close
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
