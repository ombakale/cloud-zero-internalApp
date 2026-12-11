import { useState, useEffect, useMemo } from "react";
import { useParams, useSearchParams, Link } from "react-router-dom";
import {
  ArrowLeft,
  ShieldCheck,
  AlertTriangle,
  TrendingUp,
  TrendingDown,
  Copy,
  Check,
  RefreshCw,
  Globe,
  Server,
  DollarSign,
  Sparkles,
  Layers,
  Boxes,
  ArrowUpRight,
  ArrowDownRight,
  Minus,
  Bot,
  Search,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
} from "@/components/ui/table";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  PieChart,
  Pie,
  Cell,
} from "recharts";
import { azureInrToUsd, formatAzureUsd, formatUsd, formatUsdCompact } from "@/lib/azureCurrency";

interface AzureAccountDetailResponse {
  account: {
    linkedAccountId: string;
    accountName: string;
    status: string;
    rootAccount: {
      id: string;
      name: string;
      azureBillingAccountId: string;
    };
  };
  selectedMonth: string;
  financials: {
    currentMonth: string;
    currentSpend: number;
    previousSpend: number;
    momChangePercent: number;
    historicalMonthlySpend: Array<{ month: string; cost: number }>;
  };
  variance: {
    mean: number;
    stdDev: number;
    min: number;
    max: number;
    latestVsMeanPct: number;
    volatilityCategory: string;
  } | null;
  governance: {
    hasBudget: boolean;
    status: "Budgeted" | "Unbudgeted";
    topCostDriver: string;
  };
  liveAzure?: {
    available: boolean;
    services?: Array<{
      service: string;
      cost: number;
      sharePct: number;
      previousCost?: number;
      momChangePercent?: number;
    }>;
    regions?: Array<{ region: string; cost: number; sharePct: number }>;
    resourceGroups?: Array<{ resourceGroup: string; cost: number; sharePct: number }>;
  };
}

const fmt = (n: number) => formatAzureUsd(n, "INR");

const formatCompactCurrency = (value: unknown) => formatUsdCompact(value);

const PROFESSIONAL_COLORS = [
  "#0284c7", // Sky 700
  "#0ea5e9", // Sky 500
  "#4f46e5", // Indigo 600
  "#6366f1", // Indigo 500
  "#0d9488", // Teal 600
  "#059669", // Emerald 600
  "#f59e0b", // Amber 500
  "#64748b", // Slate 500
];

function getCategory(serviceName: string): string {
  const s = (serviceName || "").toLowerCase();
  if (
    s.includes("virtual machine") ||
    s.includes("compute") ||
    s.includes("batch") ||
    s.includes("function") ||
    s.includes("app service") ||
    s.includes("container")
  ) {
    return "Compute";
  }
  if (
    s.includes("storage") ||
    s.includes("blob") ||
    s.includes("disk") ||
    s.includes("file")
  ) {
    return "Storage";
  }
  if (
    s.includes("sql") ||
    s.includes("database") ||
    s.includes("cosmos") ||
    s.includes("postgres") ||
    s.includes("redis")
  ) {
    return "Database";
  }
  if (
    s.includes("network") ||
    s.includes("virtual network") ||
    s.includes("gateway") ||
    s.includes("bandwidth") ||
    s.includes("dns") ||
    s.includes("ip") ||
    s.includes("traffic")
  ) {
    return "Networking";
  }
  if (
    s.includes("openai") ||
    s.includes("cognitive") ||
    s.includes("ai") ||
    s.includes("machine learning") ||
    s.includes("bot") ||
    s.includes("search")
  ) {
    return "AI & ML";
  }
  if (
    s.includes("monitor") ||
    s.includes("log") ||
    s.includes("insight") ||
    s.includes("security") ||
    s.includes("defender") ||
    s.includes("key vault")
  ) {
    return "Management & Security";
  }
  return "Other Services";
}

export function AzureSubscriptionDetailPage() {
  const { subscriptionId } = useParams<{ subscriptionId: string }>();
  const [searchParams] = useSearchParams();
  const monthParam = searchParams.get("month") || "";
  const nameParam = searchParams.get("name") || "";

  const [data, setData] = useState<AzureAccountDetailResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [inventorySearch, setInventorySearch] = useState("");
  const [inventoryCategory, setInventoryCategory] = useState("all");

  const fetchDetails = () => {
    if (!subscriptionId) return;
    setLoading(true);
    setError(null);

    const queryParts: string[] = [];
    if (monthParam) queryParts.push(`month=${encodeURIComponent(monthParam)}`);
    if (nameParam) queryParts.push(`name=${encodeURIComponent(nameParam)}`);
    const queryString = queryParts.length > 0 ? `?${queryParts.join("&")}` : "";

    fetch(`/api/azure/linked-accounts/${encodeURIComponent(subscriptionId)}${queryString}`)
      .then(async (res) => {
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.message || `Failed to fetch subscription details (HTTP ${res.status})`);
        }
        return res.json();
      })
      .then((json: AzureAccountDetailResponse) => {
        setData(json);
        setLoading(false);
      })
      .catch((err: any) => {
        setError(err.message || "Failed to load subscription profile.");
        setLoading(false);
      });
  };

  useEffect(() => {
    fetchDetails();
  }, [subscriptionId, monthParam, nameParam]);

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(text);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const formatMonthName = (mStr: string) => {
    if (!mStr) return "Current Month";
    const parts = mStr.split("-");
    if (parts.length < 2) return mStr;
    const [year, month] = parts;
    const date = new Date(Number(year), Number(month) - 1, 1);
    if (isNaN(date.getTime())) return mStr;
    return date.toLocaleString("default", { month: "long", year: "numeric" });
  };

  const account = data?.account || ({} as any);
  const financials = data?.financials || {
    currentMonth: "",
    currentSpend: 0,
    previousSpend: 0,
    momChangePercent: 0,
    historicalMonthlySpend: [],
  };
  const variance = data?.variance;
  const governance = data?.governance || {
    hasBudget: false,
    status: "Unbudgeted" as const,
    topCostDriver: "Cloud Infrastructure",
  };
  const liveAzure = data?.liveAzure;

  const isPositiveMoM = (financials.momChangePercent || 0) > 0;
  const isNegativeMoM = (financials.momChangePercent || 0) < 0;

  const historicalMonthlySpendUsd = (financials.historicalMonthlySpend || []).map((h) => ({
    ...h,
    cost: azureInrToUsd(h.cost, "INR"),
  }));

  const pieData = (liveAzure?.services || []).slice(0, 5).map((s) => ({
    name: s.service,
    value: azureInrToUsd(s.cost, "INR"),
  }));

  const isAiService = (name: string) => {
    const s = (name || "").toLowerCase();
    return (
      s.includes("openai") ||
      s.includes("cognitive") ||
      s.includes("machine learning") ||
      s.includes("ai") ||
      s.includes("bot") ||
      s.includes("vision") ||
      s.includes("language") ||
      s.includes("speech") ||
      s.includes("search")
    );
  };

  const aiServices = useMemo(() => {
    if (!liveAzure?.services) return [];
    return liveAzure.services.filter((s) => isAiService(s.service));
  }, [liveAzure?.services]);

  const totalAiSpend = useMemo(() => {
    return aiServices.reduce((sum, s) => sum + s.cost, 0);
  }, [aiServices]);

  const totalAiSharePct = useMemo(() => {
    const totalSpend = financials?.currentSpend || 1;
    return Number(((totalAiSpend / totalSpend) * 100).toFixed(2));
  }, [totalAiSpend, financials?.currentSpend]);

  const inventoryItems = useMemo(() => {
    if (!liveAzure?.services) return [];
    let list = liveAzure.services.map((s, idx) => {
      const currentCost = Number(s.cost);
      const prevCost =
        s.previousCost !== undefined ? Number(s.previousCost) : 0;
      const momChange =
        s.momChangePercent !== undefined
          ? Number(s.momChangePercent)
          : prevCost > 0
          ? Number((((currentCost - prevCost) / prevCost) * 100).toFixed(1))
          : 0;
      return {
        id: `az-svc-${idx}`,
        name: s.service,
        category: getCategory(s.service),
        cost: currentCost,
        previousCost: prevCost,
        momChangePercent: momChange,
        sharePct: s.sharePct,
        status: currentCost > 0 ? "Active" : "Idle",
      };
    });

    if (inventoryCategory !== "all") {
      list = list.filter((i) => i.category === inventoryCategory);
    }

    if (inventorySearch.trim()) {
      const q = inventorySearch.trim().toLowerCase();
      list = list.filter(
        (i) =>
          (i.name || "").toLowerCase().includes(q) ||
          (i.category || "").toLowerCase().includes(q)
      );
    }

    return list;
  }, [liveAzure?.services, inventoryCategory, inventorySearch]);

  if (loading) {
    return (
      <div className="min-h-screen bg-background bg-finops-grid flex flex-col items-center justify-center space-y-3 font-sans">
        <RefreshCw className="w-8 h-8 text-sky-500 animate-spin" />
        <p className="text-sm font-semibold text-slate-700 ">
          Loading 360° Azure Subscription Analytics & FOCUS Cost Data...
        </p>
        <p className="text-xs text-muted-foreground">
          Querying SQL database and FOCUS storage exports for subscription {subscriptionId}
        </p>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-background bg-finops-grid flex flex-col items-center justify-center p-6 space-y-4 font-sans">
        <AlertTriangle className="w-10 h-10 text-rose-500" />
        <h2 className="text-xl font-bold tracking-tight text-foreground">Failed to Load Subscription Profile</h2>
        <p className="text-xs text-rose-600 max-w-md text-center">{error}</p>
        <div className="flex gap-2.5 pt-2">
          <Link
            to="/azure/subscriptions"
            className="px-3 py-1.5 text-xs font-semibold rounded-md border border-input bg-background hover:bg-muted text-foreground transition-colors"
          >
            ← Back to Directory
          </Link>
          <button
            onClick={fetchDetails}
            className="px-3 py-1.5 text-xs font-semibold rounded-md bg-sky-600 text-white hover:bg-sky-700 transition-colors cursor-pointer"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background bg-finops-grid text-foreground font-sans antialiased pb-12">
      {/* Top Breadcrumb Header Bar */}
      <header className="sticky top-0 z-40 bg-white/95  border-b border-border px-6 py-3 backdrop-blur shadow-xs flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Link
            to="/azure/subscriptions"
            className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground px-2.5 py-1 rounded-md border border-input bg-background hover:bg-muted transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Subscriptions Directory</span>
          </Link>
          <span className="text-muted-foreground/40">/</span>
          <div className="flex items-center gap-2">
            <span className="text-sm font-bold text-foreground">
              {account.accountName}
            </span>
            <span className="font-mono text-xs text-muted-foreground bg-muted/40 px-2 py-0.5 rounded border border-muted/50">
              {account.linkedAccountId}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={fetchDetails}
            className="flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-md border border-input bg-background hover:bg-muted text-foreground transition-colors cursor-pointer"
          >
            <RefreshCw className="w-3 h-3 text-sky-500" />
            <span>Refresh Live Azure</span>
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {/* Subscription Identity Card */}
        <Card className="border border-muted/40 shadow-sm bg-card/60 backdrop-blur-md">
          <div className="p-5 flex flex-col md:flex-row md:items-start md:justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-xl font-bold tracking-tight text-foreground">
                  {account.accountName}
                </h1>
                {account.status === "ACTIVE" ? (
                  <Badge
                    variant="outline"
                    className="bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-400 border-emerald-300 dark:border-emerald-800 text-[10px] font-semibold"
                  >
                    ACTIVE
                  </Badge>
                ) : (
                  <Badge
                    variant="outline"
                    className="bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-400 border-rose-300 dark:border-rose-800 text-[10px] font-semibold"
                  >
                    {account.status}
                  </Badge>
                )}
                {governance.hasBudget ? (
                  <Badge
                    variant="outline"
                    className="bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300 border-sky-300 dark:border-sky-800 text-[10px] font-semibold"
                  >
                    <ShieldCheck className="w-3 h-3 mr-1" />
                    Budgeted
                  </Badge>
                ) : (
                  <Badge
                    variant="outline"
                    className="bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-400 border-amber-300 dark:border-amber-800 text-[10px] font-semibold"
                  >
                    <AlertTriangle className="w-3 h-3 mr-1" />
                    Unbudgeted
                  </Badge>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground pt-1">
                {/* Subscription ID */}
                <div className="flex items-center gap-1.5 font-mono bg-muted/40 px-2.5 py-0.5 rounded border border-muted/50">
                  <span className="text-muted-foreground">Subscription ID:</span>
                  <span className="font-semibold text-foreground">
                    {account.linkedAccountId}
                  </span>
                  <button
                    onClick={() => copyToClipboard(account.linkedAccountId)}
                    title="Copy Subscription ID"
                    className="hover:text-foreground transition-colors cursor-pointer"
                  >
                    {copiedId === account.linkedAccountId ? (
                      <Check className="w-3 h-3 text-emerald-500" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                  </button>
                </div>

                {/* Billing Account / Tenant */}
                <div className="flex items-center gap-1.5">
                  <span className="text-muted-foreground">Billing Scope:</span>
                  <span className="font-semibold text-foreground">
                    {account.rootAccount.name}
                  </span>
                </div>

                {/* Data Format */}
                <div className="flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-sky-500" />
                  <span className="text-muted-foreground">Data Standard:</span>
                  <span className="font-medium text-foreground">
                    FinOps FOCUS 1.0 Export
                  </span>
                </div>
              </div>
            </div>

            {/* Live Azure Cost Status Pill */}
            <div className="flex items-center gap-2 bg-muted/40 px-3 py-1.5 rounded-lg border border-muted/50 text-xs self-start">
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
              </span>
              <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                Live Azure FOCUS Synced
              </span>
            </div>
          </div>
        </Card>

        {/* 4 Financial KPI Cards */}
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-4">
          <Card className="border border-border bg-white p-5 rounded-xl shadow-xs transition-all hover:border-slate-300">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  PERIOD SPEND ({formatMonthName(financials.currentMonth).toUpperCase()})
                </p>
                <h3 className="text-2xl sm:text-3xl font-extrabold text-foreground tracking-tight">
                  {fmt(financials.currentSpend)}
                </h3>
                <p className="text-xs text-muted-foreground pt-0.5">
                  Billed in active billing cycle
                </p>
              </div>
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-sky-50 text-sky-600 dark:bg-sky-950/50 dark:text-sky-400">
                <DollarSign className="h-5 w-5" />
              </div>
            </div>
          </Card>

          <Card className="border border-border bg-white p-5 rounded-xl shadow-xs transition-all hover:border-slate-300">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  PREVIOUS PERIOD SPEND
                </p>
                <h3 className="text-2xl sm:text-3xl font-extrabold text-foreground tracking-tight">
                  {financials.previousSpend ? fmt(financials.previousSpend) : "—"}
                </h3>
                <div className="flex items-center gap-1.5 text-xs pt-0.5">
                  {financials.previousSpend > 0 ? (
                    <span
                      className={`inline-flex items-center gap-1 font-semibold ${
                        isPositiveMoM
                          ? "text-rose-600 dark:text-rose-500"
                          : isNegativeMoM
                          ? "text-emerald-600 dark:text-emerald-500"
                          : "text-muted-foreground"
                      }`}
                    >
                      {isPositiveMoM && <TrendingUp className="h-3.5 w-3.5" />}
                      {isNegativeMoM && <TrendingDown className="h-3.5 w-3.5" />}
                      {isPositiveMoM ? "+" : ""}
                      {financials.momChangePercent}% MoM
                    </span>
                  ) : (
                    <span className="text-muted-foreground">Prior month total</span>
                  )}
                </div>
              </div>
              <div className={`flex h-10 w-10 items-center justify-center rounded-lg ${isPositiveMoM ? "bg-rose-50 text-rose-600 dark:bg-rose-950/50 dark:text-rose-400" : "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400"}`}>
                <TrendingUp className="h-5 w-5" />
              </div>
            </div>
          </Card>

          <Card className="border border-border bg-white p-5 rounded-xl shadow-xs transition-all hover:border-slate-300">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  6-MONTH AVERAGE SPEND
                </p>
                <h3 className="text-2xl sm:text-3xl font-extrabold text-foreground tracking-tight">
                  {fmt(variance?.mean || financials.currentSpend)}
                </h3>
                <p className="text-xs text-muted-foreground pt-0.5">
                  Volatility:{" "}
                  <span className="font-semibold text-foreground">
                    {variance?.volatilityCategory || "Stable"}
                  </span>
                </p>
              </div>
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-sky-50 text-sky-600 dark:bg-sky-950/50 dark:text-sky-400">
                <Layers className="h-5 w-5" />
              </div>
            </div>
          </Card>

          <Card className="border border-border bg-white p-5 rounded-xl shadow-xs transition-all hover:border-slate-300">
            <div className="flex items-center justify-between">
              <div className="space-y-1 min-w-0 pr-2">
                <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  PRIMARY COST DRIVER
                </p>
                <h3 className="text-lg font-bold text-foreground tracking-tight truncate" title={governance.topCostDriver}>
                  {governance.topCostDriver}
                </h3>
                <p className="text-xs text-muted-foreground pt-0.5">
                  Dominant service in subscription
                </p>
              </div>
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-950/50 dark:text-amber-400 shrink-0">
                <Sparkles className="h-5 w-5" />
              </div>
            </div>
          </Card>
        </div>

        {/* Visual Charts Grid: 6-Month Spend Trend & Live Service Breakdown */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Chart 1: 6-Month Historical Spend Trajectory */}
          <Card className="border border-muted/50 shadow-sm transition-all duration-300 hover:shadow-md bg-card/60 backdrop-blur-md">
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-lg font-semibold tracking-tight text-foreground">
                    Historical Monthly Spend Trend
                  </CardTitle>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Monthly billing history from Azure FOCUS dataset
                  </p>
                </div>
                <Badge variant="outline" className="text-xs font-semibold px-2 py-0.5">
                  {financials.historicalMonthlySpend.length} Months
                </Badge>
              </div>
            </CardHeader>
            <CardContent>
              {financials.historicalMonthlySpend.length > 0 ? (
                <div className="h-[280px] w-full pt-2">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={historicalMonthlySpendUsd}
                      margin={{ top: 10, right: 20, left: 10, bottom: 5 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                      <XAxis
                        dataKey="month"
                        stroke="#94a3b8"
                        fontSize={12}
                        tickLine={false}
                        axisLine={false}
                      />
                      <YAxis
                        stroke="#94a3b8"
                        fontSize={12}
                        tickLine={false}
                        axisLine={false}
                        tickFormatter={formatCompactCurrency}
                        width={55}
                      />
                      <Tooltip
                        formatter={(val: any) => [
                          formatUsd(val),
                          "Total Spend",
                        ]}
                        contentStyle={{
                          backgroundColor: "#1e293b",
                          borderColor: "#334155",
                          borderRadius: "0.5rem",
                          color: "#fff",
                          fontSize: "12px",
                        }}
                      />
                      <Bar dataKey="cost" fill="#0284c7" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="h-[280px] flex items-center justify-center text-muted-foreground text-xs">
                  No historical cost data recorded for this subscription.
                </div>
              )}
            </CardContent>
          </Card>

          {/* Chart 2: Top Azure Services inside this subscription */}
          <Card className="border border-muted/50 shadow-sm transition-all duration-300 hover:shadow-md bg-card/60 backdrop-blur-md">
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-lg font-semibold tracking-tight text-foreground flex items-center gap-2">
                    <Server className="w-4 h-4 text-sky-500" />
                    Services Inside This Subscription
                  </CardTitle>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Azure Service breakdown ({financials.currentMonth})
                  </p>
                </div>
                {liveAzure?.services && (
                  <Badge variant="outline" className="text-xs font-semibold px-2 py-0.5">
                    {liveAzure.services.length} Services
                  </Badge>
                )}
              </div>
            </CardHeader>
            <CardContent>
              {pieData.length > 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-2 items-center gap-4 h-[280px] pt-2">
                  <div className="h-full w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={pieData}
                          dataKey="value"
                          nameKey="name"
                          cx="50%"
                          cy="50%"
                          outerRadius={80}
                          innerRadius={45}
                          paddingAngle={3}
                        >
                          {pieData.map((_, index) => (
                            <Cell
                              key={`cell-${index}`}
                              fill={PROFESSIONAL_COLORS[index % PROFESSIONAL_COLORS.length]}
                            />
                          ))}
                        </Pie>
                        <Tooltip
                          formatter={(val: any) => [
                            formatUsd(val),
                            "Cost",
                          ]}
                          contentStyle={{
                            backgroundColor: "#1e293b",
                            borderColor: "#334155",
                            borderRadius: "0.5rem",
                            color: "#fff",
                            fontSize: "12px",
                          }}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>

                  {/* Top 5 Service Legend List */}
                  <div className="space-y-2 text-xs pr-2 overflow-y-auto max-h-[250px]">
                    {pieData.map((s, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{
                              backgroundColor:
                                PROFESSIONAL_COLORS[idx % PROFESSIONAL_COLORS.length],
                            }}
                          />
                          <span className="font-medium text-foreground truncate">
                            {s.name}
                          </span>
                        </div>
                        <span className="font-mono font-semibold text-foreground shrink-0">
                          {formatUsd(s.value)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="h-[280px] flex items-center justify-center text-muted-foreground text-xs">
                  No service breakdown available.
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Dedicated AI & Machine Learning Services Pane */}
        <Card className="border border-sky-200/60 dark:border-sky-900/40 shadow-sm bg-gradient-to-br from-sky-50/40 via-white to-indigo-50/30 dark:from-slate-900 dark:via-slate-900 dark:to-sky-950/20 rounded-xl overflow-hidden">
          <CardHeader className="pb-4 border-b border-sky-100/80 dark:border-sky-950/50">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-tr from-sky-600 to-indigo-600 text-white shadow-xs">
                  <Sparkles className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <CardTitle className="text-lg font-bold tracking-tight text-foreground">
                      AI &amp; Machine Learning Services
                    </CardTitle>
                    <Badge variant="outline" className="bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300 border-sky-200 text-[10px] font-bold">
                      Azure OpenAI &amp; Cognitive
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Dedicated consumption tracking for Azure OpenAI, Cognitive Services, AI Studio &amp; Machine Learning models
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <div className="text-right">
                  <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider block">
                    Total AI Spend
                  </span>
                  <span className="text-lg font-extrabold text-sky-600 dark:text-sky-400 font-mono">
                    {fmt(totalAiSpend)}
                  </span>
                </div>
                <div className="h-8 w-px bg-slate-200 " />
                <div className="text-right">
                  <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider block">
                    Share of Subscription
                  </span>
                  <span className="text-lg font-extrabold text-foreground font-mono">
                    {totalAiSharePct}%
                  </span>
                </div>
              </div>
            </div>
          </CardHeader>

          <CardContent className="p-4 sm:p-5">
            {aiServices.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {aiServices.map((ai, idx) => (
                  <div
                    key={idx}
                    className="p-4 rounded-xl border border-sky-100 dark:border-sky-900/60 bg-white/80  shadow-2xs space-y-2 hover:border-sky-300 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <div className="p-1.5 rounded-lg bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-400">
                          <Bot className="w-4 h-4" />
                        </div>
                        <div>
                          <h4 className="text-xs font-bold text-foreground truncate max-w-[180px]" title={ai.service}>
                            {ai.service}
                          </h4>
                          <span className="text-[10px] text-slate-500 font-medium">OpenAI / Cognitive Model</span>
                        </div>
                      </div>
                      <Badge className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 text-[10px]">
                        Active
                      </Badge>
                    </div>

                    <div className="pt-2 border-t border-slate-100  flex items-center justify-between text-xs">
                      <div>
                        <span className="text-[10px] text-slate-400 block">Monthly Spend</span>
                        <span className="font-mono font-bold text-foreground">{fmt(ai.cost)}</span>
                      </div>
                      <div className="text-right">
                        <span className="text-[10px] text-slate-400 block">Sub Share</span>
                        <span className="font-mono font-semibold text-sky-600 dark:text-sky-400">{ai.sharePct}%</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-4 p-4 rounded-xl bg-slate-50/70  border border-slate-200/70  text-xs">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-lg bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-400">
                    <Sparkles className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="font-semibold text-foreground">
                      No Dedicated Azure OpenAI or AI Studio Charges This Month
                    </h4>
                    <p className="text-muted-foreground mt-0.5">
                      Azure OpenAI GPT models and Cognitive Services are not currently incurring billable token usage or deployment charges in this subscription.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Badge variant="outline" className="text-muted-foreground border-slate-300">
                    $0.00 Current Spend
                  </Badge>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Section 3: Subscription Service & Resource Inventory & Regional Distribution */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Subscription Service & Resource Inventory (2 Cols) */}
          <Card className="lg:col-span-2 border border-border shadow-sm bg-white rounded-xl overflow-hidden">
            <CardHeader className="pb-3 border-b border-border space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Boxes className="w-5 h-5 text-sky-600" />
                  <div>
                    <CardTitle className="text-lg font-bold tracking-tight text-foreground">
                      Subscription Service &amp; Resource Inventory
                    </CardTitle>
                    <p className="text-xs text-muted-foreground">
                      Granular service inventory with prior month spend &amp; MoM variance for {account.linkedAccountId}
                    </p>
                  </div>
                </div>
                <Badge variant="outline" className="text-xs font-semibold px-2 py-0.5 w-fit">
                  {inventoryItems.length} Services
                </Badge>
              </div>

              {/* Search & Category Filter Controls */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-1">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    placeholder="Search services or resources in this subscription..."
                    value={inventorySearch}
                    onChange={(e) => setInventorySearch(e.target.value)}
                    className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg bg-slate-50  border border-slate-200  text-foreground focus:outline-none focus:ring-2 focus:ring-sky-500"
                  />
                </div>

                <select
                  value={inventoryCategory}
                  onChange={(e) => setInventoryCategory(e.target.value)}
                  className="px-2.5 py-1.5 text-xs rounded-lg bg-slate-50  border border-slate-200  text-slate-700  focus:outline-none cursor-pointer"
                >
                  <option value="all">All Categories</option>
                  <option value="Compute">Compute</option>
                  <option value="Storage">Storage</option>
                  <option value="Database">Database</option>
                  <option value="Networking">Networking</option>
                  <option value="AI & ML">AI &amp; ML</option>
                  <option value="Management & Security">Management &amp; Security</option>
                  <option value="Other Services">Other Services</option>
                </select>
              </div>
            </CardHeader>

            <CardContent className="p-0">
              {inventoryItems.length > 0 ? (
                <Table>
                  <TableHeader>
                    <TableRow className="border-b border-border bg-slate-50/70 ">
                      <TableHead className="py-2.5 px-4 text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                        Service / Resource
                      </TableHead>
                      <TableHead className="py-2.5 px-4 text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                        Category
                      </TableHead>
                      <TableHead className="py-2.5 px-4 text-xs font-semibold text-muted-foreground uppercase tracking-wider text-right">
                        Last Month Spend
                      </TableHead>
                      <TableHead className="py-2.5 px-4 text-xs font-semibold text-muted-foreground uppercase tracking-wider text-right">
                        Monthly Spend
                      </TableHead>
                      <TableHead className="py-2.5 px-4 text-xs font-semibold text-muted-foreground uppercase tracking-wider text-right">
                        MoM Variance
                      </TableHead>
                      <TableHead className="py-2.5 px-4 text-xs font-semibold text-muted-foreground uppercase tracking-wider text-right">
                        Share %
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                    {inventoryItems.map((item) => (
                      <TableRow key={item.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40 transition-colors">
                        <TableCell className="py-2.5 px-4 font-semibold text-xs text-foreground">
                          {item.name}
                        </TableCell>
                        <TableCell className="py-2.5 px-4">
                          <Badge variant="outline" className="text-[10px] font-medium py-0 px-1.5 text-slate-600 ">
                            {item.category}
                          </Badge>
                        </TableCell>
                        <TableCell className="py-2.5 px-4 text-right font-mono text-xs text-muted-foreground">
                          {fmt(item.previousCost)}
                        </TableCell>
                        <TableCell className="py-2.5 px-4 text-right font-mono font-bold text-xs text-foreground">
                          {fmt(item.cost)}
                        </TableCell>
                        <TableCell className="py-2.5 px-4 text-right font-mono">
                          <span
                            className={`inline-flex items-center gap-0.5 text-xs font-semibold ${
                              item.momChangePercent > 0
                                ? "text-rose-600 dark:text-rose-400"
                                : item.momChangePercent < 0
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-slate-500"
                            }`}
                          >
                            {item.momChangePercent > 0 ? (
                              <ArrowUpRight className="w-3.5 h-3.5" />
                            ) : item.momChangePercent < 0 ? (
                              <ArrowDownRight className="w-3.5 h-3.5" />
                            ) : (
                              <Minus className="w-3 h-3" />
                            )}
                            {item.momChangePercent > 0 ? `+${item.momChangePercent.toFixed(1)}%` : `${item.momChangePercent.toFixed(1)}%`}
                          </span>
                        </TableCell>
                        <TableCell className="py-2.5 px-4 text-right font-medium text-xs text-sky-600 dark:text-sky-400">
                          {item.sharePct}%
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <p className="text-xs text-slate-400 py-8 text-center">
                  No services found matching your filter criteria.
                </p>
              )}
            </CardContent>
          </Card>

          {/* Regional Footprint */}
          <Card className="border border-muted/40 shadow-sm bg-card/60 backdrop-blur-md">
            <CardHeader className="pb-3 border-b border-muted/30">
              <div className="flex items-center gap-2">
                <Globe className="w-4 h-4 text-sky-500" />
                <div>
                  <CardTitle className="text-lg font-semibold tracking-tight text-foreground">
                    Regional Footprint
                  </CardTitle>
                  <p className="text-xs text-muted-foreground">
                    Geographic distribution of spend
                  </p>
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-4">
              {liveAzure?.regions && liveAzure.regions.length > 0 ? (
                <div className="space-y-3">
                  {liveAzure.regions.slice(0, 6).map((r, idx) => (
                    <div key={idx} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-foreground font-mono">
                          {r.region}
                        </span>
                        <span className="font-mono text-muted-foreground">
                          {fmt(r.cost)} ({r.sharePct}%)
                        </span>
                      </div>
                      <div className="w-full h-1.5 bg-muted rounded-full overflow-hidden">
                        <div
                          className="h-full bg-sky-500 rounded-full"
                          style={{ width: `${Math.min(r.sharePct, 100)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground py-8 text-center">
                  No regional data available.
                </p>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Section 4: Resource Groups Breakdown (if available) */}
        {liveAzure?.resourceGroups && liveAzure.resourceGroups.length > 0 && (
          <Card className="border border-muted/40 shadow-sm bg-card/60 backdrop-blur-md">
            <CardHeader className="pb-3 border-b border-muted/30">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-lg font-semibold tracking-tight text-foreground flex items-center gap-2">
                    <Layers className="w-4 h-4 text-sky-500" />
                    Resource Groups Inside This Subscription
                  </CardTitle>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Distribution of cost by Azure Resource Group ({financials.currentMonth})
                  </p>
                </div>
                <Badge variant="outline" className="text-xs font-semibold px-2 py-0.5">
                  {liveAzure.resourceGroups.length} Resource Groups
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow className="border-b border-muted/30 bg-muted/20 hover:bg-transparent">
                    <TableHead className="py-2.5 px-4 text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                      Resource Group
                    </TableHead>
                    <TableHead className="py-2.5 px-4 text-xs font-semibold text-muted-foreground uppercase tracking-wider text-right w-[140px]">
                      Cost
                    </TableHead>
                    <TableHead className="py-2.5 px-4 text-xs font-semibold text-muted-foreground uppercase tracking-wider text-right w-[110px]">
                      Share %
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {liveAzure.resourceGroups.slice(0, 10).map((rg, idx) => (
                    <TableRow key={idx} className="hover:bg-muted/30">
                      <TableCell className="py-2.5 px-4 font-mono font-medium text-xs text-foreground">
                        {rg.resourceGroup}
                      </TableCell>
                      <TableCell className="py-2.5 px-4 text-right font-mono font-semibold text-xs text-foreground">
                        {fmt(rg.cost)}
                      </TableCell>
                      <TableCell className="py-2.5 px-4 text-right font-medium text-xs text-sky-600 dark:text-sky-400">
                        {rg.sharePct}%
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        )}
      </main>
    </div>
  );
}

export default AzureSubscriptionDetailPage;
