import { useState, useRef } from "react";
import {
    CalendarDays,
    ChevronDown,
    Plus,
    Layers,
    Inbox,
    Shield,
    LogOut,
    SlidersHorizontal,
    X,
    LayoutGrid,
    Boxes,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/auth";
import { AdminRequestsModal } from "./AdminRequestsModal";
import { useAccountRequests } from "@/lib/useAccountRequests";

export type Provider = "aws" | "azure" | "gcp";

export interface AccountOption {
    id: string;
    name: string;
    path: string;
    accountId?: string;
    accountName?: string;
}

export interface SidebarProps {
    months: string[];
    selectedMonth: string;
    onMonthChange: (month: string) => void;
    activeProvider: Provider;
    awsAccounts?: AccountOption[];
    selectedAwsAccount?: string;
    onAwsAccountChange?: (accountId: string) => void;
}

export function Sidebar({
    months = [],
    selectedMonth = "",
    onMonthChange = () => { },
    activeProvider = "aws",
    awsAccounts = [],
    selectedAwsAccount = "account-1",
    onAwsAccountChange = () => { },
}: SidebarProps) {
    const navigate = useNavigate();
    const { user, logout, isAdmin } = useAuth();
    const { records } = useAccountRequests();
    const [isOpen, setIsOpen] = useState(false);
    const [isAdminRequestsOpen, setIsAdminRequestsOpen] = useState(false);
    const closeTimeoutRef = useRef<NodeJS.Timeout | null>(null);

    const pendingRequestsCount = records.filter(
        (r) => (r.status || "pending") === "pending"
    ).length;

    const handleMouseEnter = () => {
        if (closeTimeoutRef.current) {
            clearTimeout(closeTimeoutRef.current);
            closeTimeoutRef.current = null;
        }
        setIsOpen(true);
    };

    const handleMouseLeave = () => {
        closeTimeoutRef.current = setTimeout(() => {
            setIsOpen(false);
        }, 280);
    };

    const handleLogout = () => {
        logout();
        navigate("/login");
    };

    const formatMonthName = (mStr: string) => {
        if (!mStr) return "Select Month";
        const [year, month] = mStr.split("-");
        const date = new Date(Number(year), Number(month) - 1, 1);
        return date.toLocaleString("default", {
            month: "long",
            year: "numeric",
        });
    };

    return (
        <>
            {/* Compact Controls Pill Trigger */}
            <div
                onMouseEnter={handleMouseEnter}
                onClick={() => setIsOpen(true)}
                className="fixed top-20 left-0 z-40 flex items-center group cursor-pointer"
            >
                <div className="flex items-center gap-2 py-2.5 px-3 bg-card/95 backdrop-blur-md border border-l-0 border-border rounded-r-xl shadow-md text-foreground hover:bg-muted/90 transition-all">
                    <SlidersHorizontal className="w-4 h-4 text-indigo-600 dark:text-indigo-400 group-hover:scale-110 transition-transform" />
                    <span className="text-xs font-semibold select-none hidden sm:inline">Controls</span>
                    {isAdmin && pendingRequestsCount > 0 && (
                        <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">
                            {pendingRequestsCount}
                        </span>
                    )}
                </div>
            </div>

            {/* Backdrop */}
            {isOpen && (
                <div
                    onClick={() => setIsOpen(false)}
                    className="fixed inset-0 bg-slate-950/30 backdrop-blur-[2px] z-40 transition-opacity"
                />
            )}

            {/* Slide-out FinOps Control Drawer */}
            <aside
                onMouseEnter={handleMouseEnter}
                onMouseLeave={handleMouseLeave}
                className={`fixed top-0 left-0 bottom-0 z-50 w-72 sm:w-80 bg-sidebar text-sidebar-foreground border-r border-sidebar-border shadow-2xl transition-transform duration-300 ease-out flex flex-col justify-between ${
                    isOpen ? "translate-x-0" : "-translate-x-full"
                }`}
            >
                <div className="p-5 space-y-6 overflow-y-auto">
                    {/* Header */}
                    <div className="flex items-center justify-between pb-3.5 border-b border-sidebar-border">
                        <div className="flex items-center gap-2.5">
                            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
                                <SlidersHorizontal className="w-3.5 h-3.5" />
                            </div>
                            <div>
                                <span className="text-sm font-bold block leading-none">
                                    {activeProvider === "aws" ? "AWS Controls" : activeProvider === "azure" ? "Azure Controls" : "GCP Controls"}
                                </span>
                                <span className="text-[11px] text-muted-foreground">Scope &amp; quick actions</span>
                            </div>
                        </div>
                        <button
                            onClick={() => setIsOpen(false)}
                            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    </div>

                    {/* AWS Account Selector */}
                    {activeProvider === "aws" && awsAccounts && awsAccounts.length > 0 && (
                        <div className="space-y-1.5">
                            <label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                                AWS Account
                            </label>
                            <div className="relative flex items-center rounded-xl border border-border bg-muted/40 px-3 py-2.5 transition-colors focus-within:border-indigo-500">
                                <Layers className="h-4 w-4 text-amber-500 shrink-0 mr-2" />
                                <select
                                    value={selectedAwsAccount}
                                    onChange={(e) => onAwsAccountChange(e.target.value)}
                                    className="w-full appearance-none bg-transparent pr-6 text-xs font-semibold text-foreground focus:outline-none cursor-pointer"
                                    title="Select AWS Account"
                                >
                                    {awsAccounts.map((acc) => {
                                        const displayName =
                                            acc.accountName && acc.accountId
                                                ? `${acc.accountName} (${acc.accountId})`
                                                : acc.name;
                                        return (
                                            <option key={acc.id} value={acc.id} className="bg-card text-foreground font-medium">
                                                {displayName}
                                            </option>
                                        );
                                    })}
                                </select>
                                <ChevronDown className="pointer-events-none absolute right-3 h-3.5 w-3.5 text-muted-foreground" />
                            </div>
                        </div>
                    )}

                    {/* Billing Month Selector */}
                    {months.length > 0 && (
                        <div className="space-y-1.5">
                            <label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                                Billing Period
                            </label>
                            <div className="relative flex items-center rounded-xl border border-border bg-muted/40 px-3 py-2.5 transition-colors focus-within:border-indigo-500">
                                <CalendarDays className="h-4 w-4 text-indigo-500 shrink-0 mr-2" />
                                <select
                                    value={selectedMonth}
                                    onChange={(e) => onMonthChange(e.target.value)}
                                    className="w-full appearance-none bg-transparent pr-6 text-xs font-semibold text-foreground focus:outline-none cursor-pointer"
                                >
                                    {months.map((m) => (
                                        <option key={m} value={m} className="bg-card text-foreground font-medium">
                                            {formatMonthName(m)}
                                        </option>
                                    ))}
                                </select>
                                <ChevronDown className="pointer-events-none absolute right-3 h-3.5 w-3.5 text-muted-foreground" />
                            </div>
                        </div>
                    )}

                    {/* Quick Links */}
                    <div className="pt-3 border-t border-sidebar-border space-y-2">
                        <label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                            Quick Navigation
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                            <button
                                onClick={() => {
                                    setIsOpen(false);
                                    navigate("/");
                                }}
                                className="flex items-center gap-2 rounded-xl border border-border bg-card hover:bg-muted px-3 py-2 text-xs font-medium transition-colors cursor-pointer"
                            >
                                <LayoutGrid className="w-3.5 h-3.5 text-indigo-500" />
                                <span>Multi-Cloud</span>
                            </button>
                            <button
                                onClick={() => {
                                    setIsOpen(false);
                                    navigate("/inventory");
                                }}
                                className="flex items-center gap-2 rounded-xl border border-border bg-card hover:bg-muted px-3 py-2 text-xs font-medium transition-colors cursor-pointer"
                            >
                                <Boxes className="w-3.5 h-3.5 text-cyan-500" />
                                <span>Inventory</span>
                            </button>
                        </div>
                    </div>

                    {/* Actions */}
                    <div className="pt-3 border-t border-sidebar-border space-y-2.5">
                        <label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                            Governance Actions
                        </label>

                        <button
                            onClick={() => {
                                setIsOpen(false);
                                navigate("/newrequest");
                            }}
                            className="w-full flex items-center justify-center gap-2 rounded-xl obscura-aura hover:opacity-95 text-white px-4 py-2.5 text-xs font-semibold shadow-sm shadow-indigo-600/25 transition-all cursor-pointer"
                        >
                            <Plus size={15} />
                            <span>New Account Request</span>
                        </button>

                        {isAdmin && (
                            <button
                                onClick={() => {
                                    setIsOpen(false);
                                    setIsAdminRequestsOpen(true);
                                }}
                                className="w-full relative flex items-center justify-between rounded-xl border border-border bg-card hover:bg-muted px-3.5 py-2.5 text-xs font-semibold text-foreground transition-colors cursor-pointer"
                                title="Manage Account Provisioning Requests"
                            >
                                <div className="flex items-center gap-2">
                                    <Inbox size={15} className="text-indigo-500" />
                                    <span>Review Requests</span>
                                </div>
                                {pendingRequestsCount > 0 && (
                                    <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-500 px-1.5 text-[10px] font-bold text-white">
                                        {pendingRequestsCount}
                                    </span>
                                )}
                            </button>
                        )}
                    </div>
                </div>

                {/* Bottom Section */}
                <div className="p-5 border-t border-sidebar-border bg-muted/30 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                        <div className="space-y-0.5 min-w-0">
                            <div className="flex items-center gap-1.5">
                                <span className="text-xs font-bold text-foreground truncate">
                                    {user?.name || "Administrator"}
                                </span>
                                {isAdmin && (
                                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border border-indigo-500/25">
                                        <Shield className="w-2.5 h-2.5" />
                                        Admin
                                    </span>
                                )}
                            </div>
                            <p className="text-[11px] text-muted-foreground truncate">
                                {user?.email}
                            </p>
                        </div>
                    </div>

                    <button
                        onClick={handleLogout}
                        className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl border border-rose-500/25 bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 text-xs font-semibold transition-all cursor-pointer"
                        title="Sign Out"
                    >
                        <LogOut size={14} />
                        <span>Sign Out</span>
                    </button>
                </div>
            </aside>

            <AdminRequestsModal
                isOpen={isAdminRequestsOpen}
                onClose={() => setIsAdminRequestsOpen(false)}
            />
        </>
    );
}
