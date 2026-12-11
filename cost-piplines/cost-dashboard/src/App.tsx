import { useState, useEffect, useMemo, Component, ReactNode, ErrorInfo } from "react";
import { useLocation } from "react-router-dom";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Navbar, type Provider, type AccountOption } from "@/components/Navbar";
import { Sidebar } from "@/components/Sidebar";
import { KpiCards } from "@/components/KpiCards";
import { DataTables } from "@/components/DataTables";
import { OrganizationGovernanceSection } from "@/components/OrganizationGovernanceSection";
import { ChartsSection } from "@/components/ChartsSection";
import { AzureDashboard } from "@/components/azure/AzureDashboard";
import { useCsv } from "@/lib/useCsv";
import type { MonthTotal, AzureMonthlyTotal } from "@/lib/types";

interface ErrorBoundaryProps {
    children: ReactNode;
}

interface ErrorBoundaryState {
    hasError: boolean;
    error: Error | null;
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
    public state: ErrorBoundaryState = {
        hasError: false,
        error: null,
    };

    public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
        return { hasError: true, error };
    }

    public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
        console.error("ErrorBoundary caught an error:", error, errorInfo);
    }

    public render() {
        if (this.state.hasError) {
            return (
                <div className="p-8 text-center rounded-xl border border-rose-500/30 bg-rose-500/10 my-8">
                    <h2 className="text-lg font-bold text-rose-600 mb-2">Something went wrong rendering this section</h2>
                    <p className="text-xs text-muted-foreground mb-4">
                        {this.state.error?.message || "An unexpected error occurred."}
                    </p>
                    <button
                        onClick={() => this.setState({ hasError: false, error: null })}
                        className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-rose-600 text-white hover:bg-rose-700 transition-colors cursor-pointer"
                    >
                        Try Again
                    </button>
                </div>
            );
        }
        return this.props.children;
    }
}

const DEFAULT_AWS_ACCOUNTS: AccountOption[] = [
    {
        id: "account-1",
        name: "AWS Account 1 (Primary)",
        accountId: "account-1",
        accountName: "AWS Primary",
        path: "/data",
    },
    {
        id: "account-2",
        name: "AWS Account 2 (Secondary)",
        accountId: "account-2",
        accountName: "AWS Secondary",
        path: "/data/accounts/account-2",
    },
];

const DEFAULT_AZURE_ACCOUNTS: AccountOption[] = [
    {
        id: "account-1",
        name: "Azure Subscription 1 (Primary)",
        accountId: "da60cf86-4c9b-4a5c-b60d-ffcfff067740",
        accountName: "Azure Primary",
        path: "/data/azure",
    },
    {
        id: "account-2",
        name: "Azure Subscription 2 (Secondary)",
        accountId: "b727a530-a0d5-4fb8-bd40-d8f9763e97db",
        accountName: "Azure Secondary",
        path: "/data/azure/accounts/account-2",
    },
];

const formatAwsAccount = (acc: AccountOption): AccountOption => {
    const rawName = (acc.name || "").replace(/\s*\(Primary\)/gi, "").replace(/\s*\(Secondary\)/gi, "").trim();
    let accountName = acc.accountName ? acc.accountName.replace(/\s*\(Primary\)/gi, "").replace(/\s*\(Secondary\)/gi, "").trim() : "";
    let accountId = acc.accountId || "";

    const match = rawName.match(/\(([^)]+)\)/);
    if (match) {
        accountId = match[1];
        accountName = rawName.replace(/\s*\([^)]+\)/, "").trim();
    } else if (!accountName) {
        accountName = rawName;
    }

    const cleanId = (accountId || acc.id || "").replace(/[^0-9]/g, "");
    if (cleanId === "account-2" || acc.id === "account-2") {
        accountName = "AWS Secondary";
    } else if (cleanId === "account-1" || acc.id === "account-1") {
        accountName = "AWS Primary";
    }

    return {
        ...acc,
        name: accountId && accountName ? `${accountName} (${accountId})` : (accountName || rawName),
        accountName: accountName || rawName,
        accountId: accountId || acc.id,
    };
};

export default function App() {
    const location = useLocation();
    const isAzure = location.pathname.startsWith("/azure") || new URLSearchParams(location.search).get("provider") === "azure";
    const isGcp = location.pathname.startsWith("/gcp") || new URLSearchParams(location.search).get("provider") === "gcp";
    const [activeProvider, setActiveProvider] = useState<Provider>(isGcp ? "gcp" : isAzure ? "azure" : "aws");

    useEffect(() => {
        const isAzureRoute = location.pathname.startsWith("/azure") || new URLSearchParams(location.search).get("provider") === "azure";
        const isGcpRoute = location.pathname.startsWith("/gcp") || new URLSearchParams(location.search).get("provider") === "gcp";
        setActiveProvider(isGcpRoute ? "gcp" : isAzureRoute ? "azure" : "aws");
    }, [location.pathname, location.search]);
    const [awsAccounts, setAwsAccounts] = useState<AccountOption[]>(DEFAULT_AWS_ACCOUNTS);
    const initialAwsAcc = new URLSearchParams(location.search).get("account") || "account-1";
    const [selectedAwsAccount, setSelectedAwsAccount] = useState<string>(initialAwsAcc);
    const [azureAccounts, setAzureAccounts] = useState<AccountOption[]>(DEFAULT_AZURE_ACCOUNTS);
    const [selectedAzureAccount, setSelectedAzureAccount] = useState<string>("account-1");

    // Fetch AWS accounts from SQL Server database API (with fallback)
    useEffect(() => {
        fetch("/api/aws/accounts")
            .then((res) => {
                if (res.ok) return res.json();
                return fetch("/data/accounts.json").then((r) => (r.ok ? r.json() : null));
            })
            .then((data) => {
                if (Array.isArray(data) && data.length > 0) {
                    const formatted = data.map(formatAwsAccount);
                    setAwsAccounts(formatted);
                    if (!formatted.some((a) => a.id === selectedAwsAccount)) {
                        setSelectedAwsAccount(formatted[0].id);
                    }
                }
            })
            .catch(() => {
                // Fallback to default accounts
            });
    }, []);

    // Fetch Azure accounts from SQL Server database API (with fallback)
    useEffect(() => {
        fetch("/api/azure/accounts")
            .then((res) => {
                if (res.ok) return res.json();
                return fetch("/data/azure/accounts.json").then((r) => (r.ok ? r.json() : null));
            })
            .then((data) => {
                if (Array.isArray(data) && data.length > 0) {
                    setAzureAccounts(data);
                    if (!data.some((a) => a.id === selectedAzureAccount)) {
                        setSelectedAzureAccount(data[0].id);
                    }
                }
            })
            .catch(() => {
                // Fallback to default accounts
            });
    }, []);

    const currentAwsAccount = useMemo(() => {
        return awsAccounts.find((a) => a.id === selectedAwsAccount) || awsAccounts[0];
    }, [awsAccounts, selectedAwsAccount]);

    const currentAzureAccount = useMemo(() => {
        return azureAccounts.find((a) => a.id === selectedAzureAccount) || azureAccounts[0];
    }, [azureAccounts, selectedAzureAccount]);

    const awsBasePath = currentAwsAccount?.path || "/data";
    const azureBasePath = currentAzureAccount?.path || "/data/azure";

    // Monthly totals for active AWS account and active Azure account
    const { data: awsMonthly } = useCsv<MonthTotal>(`${awsBasePath}/monthly_totals_last_6_months.csv`);
    const { data: azureMonthly } = useCsv<AzureMonthlyTotal>(`${azureBasePath}/azure_usage_monthly_totals.csv`);

    // Restrict AWS months strictly to the last 6 months (e.g. 2026-04 to 2026-09)
    const awsMonths = useMemo(() => {
        const sorted = awsMonthly
            .filter((m) => m && m.Month)
            .map((m) => m.Month)
            .sort();
        return sorted.slice(-6);
    }, [awsMonthly]);

    const azureMonths = useMemo(() => azureMonthly.map((m) => m.Month).sort(), [azureMonthly]);

    const months = activeProvider === "aws" ? awsMonths : azureMonths;

    const [selectedMonth, setSelectedMonth] = useState<string>("");

    useEffect(() => {
        if (months.length > 0 && !months.includes(selectedMonth)) {
            setSelectedMonth(months[months.length - 1]);
        }
    }, [months, selectedMonth]);

    const handleProviderChange = (provider: Provider) => {
        setActiveProvider(provider);
        setSelectedMonth("");
    };

    const handleAwsAccountChange = (accountId: string) => {
        setSelectedAwsAccount(accountId);
        setSelectedMonth("");
    };

    const handleAzureAccountChange = (accountId: string) => {
        setSelectedAzureAccount(accountId);
        setSelectedMonth("");
    };

    return (
        <TooltipProvider>
            <div className="min-h-screen bg-background bg-finops-grid text-foreground font-sans antialiased">
                <Navbar
                    activeProvider={activeProvider}
                    onProviderChange={handleProviderChange}
                />

                <Sidebar
                    months={months}
                    selectedMonth={selectedMonth}
                    onMonthChange={setSelectedMonth}
                    activeProvider={activeProvider}
                    awsAccounts={awsAccounts}
                    selectedAwsAccount={selectedAwsAccount}
                    onAwsAccountChange={handleAwsAccountChange}
                />

                <main className="mx-auto max-w-[1600px] space-y-6 px-4 py-6 sm:px-6 lg:px-8">
                    {/* Obscura Editorial Context Header Bar */}
                    <div className="obscura-in overflow-hidden rounded-2xl border border-border bg-white shadow-[0_8px_30px_-14px_rgba(79,70,229,0.2)]">
                        <div className="h-2 w-full obscura-aura" />
                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 px-5 py-4">
                            <div>
                                <div className="flex items-center gap-2.5">
                                    <span className="font-mono text-[11px] font-bold text-indigo-600">
                                        [{activeProvider.toUpperCase()}]
                                    </span>
                                    <h1 className="font-display text-lg font-bold tracking-[-0.02em] text-foreground">
                                        {activeProvider === "aws" ? "Spend & Governance Overview" : "Azure Cost & Governance Overview"}
                                    </h1>
                                </div>
                                <p className="text-xs text-muted-foreground mt-0.5">
                                    {activeProvider === "aws"
                                        ? `Active scope · ${currentAwsAccount?.name || "Primary Account"}`
                                        : `Active scope · ${currentAzureAccount?.name || "Enterprise Subscription"}`}
                                </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-2.5">
                                {activeProvider === "aws" && awsAccounts.length > 0 && (
                                    <select
                                        value={selectedAwsAccount}
                                        onChange={(e) => handleAwsAccountChange(e.target.value)}
                                        className="h-9 rounded-xl border border-border bg-card px-3 text-xs font-semibold text-foreground focus:outline-none focus:border-indigo-500 cursor-pointer"
                                        aria-label="Select AWS Account"
                                    >
                                        {awsAccounts.map((acc) => (
                                            <option key={acc.id} value={acc.id} className="bg-white text-foreground">
                                                {acc.accountName && acc.accountId
                                                    ? `${acc.accountName} (${acc.accountId})`
                                                    : acc.name}
                                            </option>
                                        ))}
                                    </select>
                                )}

                                {months.length > 0 && (
                                    <select
                                        value={selectedMonth}
                                        onChange={(e) => setSelectedMonth(e.target.value)}
                                        className="h-9 rounded-xl border border-border bg-card px-3 font-mono text-xs font-semibold text-foreground focus:outline-none focus:border-indigo-500 cursor-pointer"
                                        aria-label="Select Billing Month"
                                    >
                                        {months.map((m) => (
                                            <option key={m} value={m} className="bg-white text-foreground">
                                                [{m}]
                                            </option>
                                        ))}
                                    </select>
                                )}
                            </div>
                        </div>
                    </div>

                    <ErrorBoundary>
                        {activeProvider === "aws" ? (
                            <>
                                <KpiCards selectedMonth={selectedMonth} basePath={awsBasePath} />
                                <ChartsSection selectedMonth={selectedMonth} basePath={awsBasePath} />
                                <DataTables selectedMonth={selectedMonth} basePath={awsBasePath} />
                                <OrganizationGovernanceSection selectedMonth={selectedMonth} basePath={awsBasePath} />
                            </>
                        ) : (
                            <AzureDashboard selectedMonth={selectedMonth} basePath={azureBasePath} />
                        )}
                    </ErrorBoundary>
                </main>
            </div>
        </TooltipProvider>
    );
}
