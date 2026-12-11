import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { BarChart3, Layers, LayoutGrid, Boxes, LogOut } from "lucide-react";
import { CloudZeroLogo } from "@/components/CloudZeroLogo";
import { useAuth } from "@/lib/auth";

export type Provider = "aws" | "azure" | "gcp";

export interface AccountOption {
    id: string;
    name: string;
    path: string;
    accountId?: string;
    accountName?: string;
}

export type AwsAccountOption = AccountOption;
export type AzureAccountOption = AccountOption;
export type GcpProjectOption = AccountOption;

export interface NavbarProps {
    months?: string[];
    selectedMonth?: string;
    onMonthChange?: (month: string) => void;
    activeProvider?: Provider;
    onProviderChange?: (provider: Provider) => void;
    awsAccounts?: AccountOption[];
    selectedAwsAccount?: string;
    onAwsAccountChange?: (accountId: string) => void;
    azureAccounts?: AccountOption[];
    selectedAzureAccount?: string;
    onAzureAccountChange?: (accountId: string) => void;
}

export function Navbar({
    activeProvider = "aws",
    onProviderChange = () => { },
}: NavbarProps) {
    const location = useLocation();
    const navigate = useNavigate();
    const { user, logout } = useAuth();

    const isLinkedAccounts = location.pathname.startsWith("/linked-accounts");
    const isSubscriptions = location.pathname.startsWith("/azure/subscriptions") || location.pathname.startsWith("/azure/linked-accounts");
    const isGcpProjects = location.pathname.startsWith("/gcp/projects");
    const isInventory = location.pathname.startsWith("/inventory") || location.pathname.startsWith("/resources");
    const isOverview =
        location.pathname === "/aws" ||
        location.pathname === "/dashboard" ||
        location.pathname === "/azure" ||
        location.pathname === "/gcp";

    const handleProviderToggle = (v: Provider) => {
        onProviderChange(v);
        if (v === "azure") {
            navigate(isLinkedAccounts || isGcpProjects ? "/azure/subscriptions" : "/azure");
        } else if (v === "aws") {
            navigate(isSubscriptions || isGcpProjects ? "/linked-accounts" : "/aws");
        } else if (v === "gcp") {
            navigate(isLinkedAccounts || isSubscriptions ? "/gcp/projects" : "/gcp");
        }
    };

    const navItemClass = (active: boolean, activeTextClass = "text-indigo-600 dark:text-indigo-400") =>
        `flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap ${
            active
                ? `bg-card ${activeTextClass} shadow-xs ring-1 ring-border/70`
                : "text-muted-foreground hover:text-foreground hover:bg-card/50"
        }`;

    const activeAccent =
        activeProvider === "azure"
            ? "text-sky-600 dark:text-sky-400"
            : activeProvider === "gcp"
            ? "text-blue-600 dark:text-blue-400"
            : "text-indigo-600 dark:text-indigo-400";

    const initials = (user?.name || user?.email || "A")
        .split(/[\s@._-]+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((s) => s[0]?.toUpperCase())
        .join("");

    return (
        <header className="sticky top-0 z-40 border-b border-border/80 bg-card/85 backdrop-blur-xl px-4 sm:px-6 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div className="max-w-[1600px] mx-auto flex items-center justify-between gap-4">
                {/* Brand + Primary Navigation */}
                <div className="flex items-center gap-5 min-w-0">
                    <Link
                        to="/"
                        className="flex items-center gap-3 group shrink-0"
                        title="Back to Multi-Cloud Overview"
                    >
                        <CloudZeroLogo size="sm" />
                        <span className="hidden lg:inline-block pl-3 border-l border-border text-[11px] font-medium text-muted-foreground">
                            {isInventory
                                ? "Resource Inventory"
                                : activeProvider === "aws"
                                ? "AWS Analytics"
                                : activeProvider === "azure"
                                ? "Azure Analytics"
                                : "GCP Analytics"}
                        </span>
                    </Link>

                    {/* Segmented Navigation */}
                    <nav className="flex items-center gap-1 bg-muted/75 p-1 rounded-xl border border-border/70 overflow-x-auto">
                        <Link to="/" className={navItemClass(location.pathname === "/" || location.pathname === "/overview")}>
                            <LayoutGrid className="w-3.5 h-3.5" />
                            <span>Multi-Cloud</span>
                        </Link>
                        <Link
                            to={activeProvider === "azure" ? "/azure" : activeProvider === "gcp" ? "/gcp" : "/aws"}
                            className={navItemClass(isOverview, activeAccent)}
                        >
                            <BarChart3 className="w-3.5 h-3.5" />
                            <span>Overview</span>
                        </Link>
                        <Link
                            to={
                                activeProvider === "azure"
                                    ? "/azure/subscriptions"
                                    : activeProvider === "gcp"
                                    ? "/gcp/projects"
                                    : "/linked-accounts"
                            }
                            className={navItemClass(isLinkedAccounts || isSubscriptions || isGcpProjects, activeAccent)}
                        >
                            <Layers className="w-3.5 h-3.5" />
                            <span>
                                {activeProvider === "azure"
                                    ? "Subscriptions"
                                    : activeProvider === "gcp"
                                    ? "Projects"
                                    : "Linked Accounts"}
                            </span>
                        </Link>
                        <Link to="/inventory" className={navItemClass(isInventory, activeAccent)}>
                            <Boxes className="w-3.5 h-3.5" />
                            <span>Inventory</span>
                        </Link>
                    </nav>
                </div>

                {/* Right Controls: Provider Toggle + Theme + User */}
                <div className="flex items-center gap-2.5 shrink-0">
                    {!isInventory && (
                        <Tabs
                            value={activeProvider}
                            onValueChange={(v) => handleProviderToggle(v as Provider)}
                            className="w-auto hidden sm:block"
                        >
                            <TabsList className="bg-muted/80 p-1 rounded-xl border border-border/70 h-9">
                                <TabsTrigger
                                    value="aws"
                                    className="px-3 py-1 text-xs font-semibold data-[state=active]:bg-card data-[state=active]:text-indigo-600 data-[state=active]:shadow-xs dark:data-[state=active]:text-indigo-400 rounded-lg transition-all cursor-pointer gap-1.5"
                                >
                                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                                    AWS
                                </TabsTrigger>
                                <TabsTrigger
                                    value="azure"
                                    className="px-3 py-1 text-xs font-semibold data-[state=active]:bg-card data-[state=active]:text-sky-600 data-[state=active]:shadow-xs dark:data-[state=active]:text-sky-400 rounded-lg transition-all cursor-pointer gap-1.5"
                                >
                                    <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />
                                    Azure
                                </TabsTrigger>
                                <TabsTrigger
                                    value="gcp"
                                    className="px-3 py-1 text-xs font-semibold data-[state=active]:bg-card data-[state=active]:text-blue-600 data-[state=active]:shadow-xs dark:data-[state=active]:text-blue-400 rounded-lg transition-all cursor-pointer gap-1.5"
                                >
                                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                    GCP
                                </TabsTrigger>
                            </TabsList>
                        </Tabs>
                    )}

                    {user && (
                        <div className="hidden lg:flex items-center gap-2 pl-2 border-l border-border/80">
                            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 text-xs font-bold ring-1 ring-indigo-500/25">
                                {initials || "U"}
                            </div>
                            <button
                                type="button"
                                onClick={() => {
                                    logout();
                                    navigate("/login");
                                }}
                                className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                                title={`Sign out (${user.email})`}
                                aria-label="Sign out"
                            >
                                <LogOut className="w-3.5 h-3.5" />
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </header>
    );
}
