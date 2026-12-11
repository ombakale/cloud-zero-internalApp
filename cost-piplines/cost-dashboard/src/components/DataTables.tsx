import { useState, useMemo } from "react";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import {
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { useCsv } from "@/lib/useCsv";
import type { ServiceCost, RecurringRow } from "@/lib/types";
import { Search, ChevronLeft, ChevronRight } from "lucide-react";

interface DataTablesProps {
  selectedMonth: string;
  basePath?: string;
}

export function DataTables({ selectedMonth, basePath = "/data" }: DataTablesProps) {
  // Static latest month fallbacks
  const { data: services } = useCsv<ServiceCost>(
    `${basePath}/latest_month_services.csv`,
  );
  const { data: recurring } = useCsv<RecurringRow>(
    `${basePath}/recurring_vs_onetime.csv`,
  );

  // Wide service costs containing full 6 months history
  const { data: wideServices } = useCsv<any>(`${basePath}/cost_by_service_wide.csv`);

  // Determine if wideServices is formatted as:
  // Format A (Month-first): [{ Month: "2026-09", "EC2": 100, ... }]
  // Format B (Service-first): [{ Service: "EC2", "2026-09": 100, "Total Cost": 500, ... }]
  const isServiceFirst = useMemo(() => {
    if (!wideServices || wideServices.length === 0) return false;
    return Boolean(wideServices[0] && ("Service" in wideServices[0] || !("Month" in wideServices[0])));
  }, [wideServices]);

  // Determine sorted months list from wide dataset
  const sortedMonths = useMemo(() => {
    if (!wideServices || wideServices.length === 0) return [];
    if (isServiceFirst) {
      const sample = wideServices[0] || {};
      return Object.keys(sample).filter((k) => /^\d{4}-\d{2}$/.test(k)).sort();
    }
    return [...new Set(wideServices.filter((r) => r && r.Month).map((r) => r.Month))].sort();
  }, [wideServices, isServiceFirst]);

  // Determine effective current month (selectedMonth if available; else latest month in dataset)
  const effectiveMonth = useMemo(() => {
    if (selectedMonth && sortedMonths.includes(selectedMonth)) {
      return selectedMonth;
    }
    if (sortedMonths.length > 0) {
      return sortedMonths[sortedMonths.length - 1];
    }
    return selectedMonth || "";
  }, [selectedMonth, sortedMonths]);

  // Determine previous month relative to effectiveMonth
  const prevMonth = useMemo(() => {
    if (sortedMonths.length === 0 || !effectiveMonth) return null;
    const idx = sortedMonths.indexOf(effectiveMonth);
    return idx > 0 ? sortedMonths[idx - 1] : null;
  }, [sortedMonths, effectiveMonth]);

  // Dynamically compute the services and costs for effectiveMonth and prevMonth
  const serviceComparisons = useMemo(() => {
    if (!wideServices || wideServices.length === 0) {
      return (services || []).map((s) => ({
        Service: s ? s.Service : "",
        CurrentCost: s ? s.Cost : 0,
        PreviousCost: 0,
      }));
    }

    const list: { Service: string; CurrentCost: number; PreviousCost: number }[] = [];

    if (isServiceFirst) {
      // Each row is a service, with months as columns
      for (const row of wideServices) {
        if (!row || !row.Service) continue;
        const currentCost = effectiveMonth ? Number(row[effectiveMonth]) : 0;
        const previousCost = prevMonth ? Number(row[prevMonth]) : 0;

        const cleanCurrent = isNaN(currentCost) ? 0 : currentCost;
        const cleanPrevious = isNaN(previousCost) ? 0 : previousCost;

        if (cleanCurrent > 0 || cleanPrevious > 0) {
          list.push({
            Service: row.Service,
            CurrentCost: cleanCurrent,
            PreviousCost: cleanPrevious,
          });
        }
      }
    } else {
      // Each row is a month, with services as columns
      const currentMonthRow = wideServices.find((r) => r && r.Month === effectiveMonth);
      const previousMonthRow = prevMonth ? wideServices.find((r) => r && r.Month === prevMonth) : null;

      const rowKeys = currentMonthRow ? Object.keys(currentMonthRow) : [];
      const serviceKeys = rowKeys.filter((k) => k !== "Month" && k !== "Total Cost");

      for (const service of serviceKeys) {
        const currentCost = currentMonthRow ? Number(currentMonthRow[service]) : 0;
        const previousCost = previousMonthRow ? Number(previousMonthRow[service]) : 0;

        const cleanCurrent = isNaN(currentCost) ? 0 : currentCost;
        const cleanPrevious = isNaN(previousCost) ? 0 : previousCost;

        if (cleanCurrent > 0 || cleanPrevious > 0) {
          list.push({
            Service: service,
            CurrentCost: cleanCurrent,
            PreviousCost: cleanPrevious,
          });
        }
      }
    }

    if (list.length === 0 && services && services.length > 0) {
      return services.map((s) => ({
        Service: s ? s.Service : "",
        CurrentCost: s ? s.Cost : 0,
        PreviousCost: 0,
      }));
    }

    return list.sort((a, b) => b.CurrentCost - a.CurrentCost || b.PreviousCost - a.PreviousCost);
  }, [services, wideServices, effectiveMonth, prevMonth, isServiceFirst]);

  // Search states
  const [searchServices, setSearchServices] = useState("");
  const [searchRecurring, setSearchRecurring] = useState("");

  // Pagination states
  const [pageServices, setPageServices] = useState(1);
  const [pageRecurring, setPageRecurring] = useState(1);

  const ITEMS_PER_PAGE = 8;

  // Filter & Paginate 1: Services
  const filteredServices = serviceComparisons.filter((s) =>
    s && s.Service && String(s.Service).toLowerCase().includes(searchServices.toLowerCase())
  );
  const totalPagesServices = Math.ceil(filteredServices.length / ITEMS_PER_PAGE);
  const paginatedServices = filteredServices.slice(
    (pageServices - 1) * ITEMS_PER_PAGE,
    pageServices * ITEMS_PER_PAGE
  );

  // Filter & Paginate 2: Service Usage Frequency
  const filteredRecurring = (recurring || []).filter((r) =>
    r && r.Service && String(r.Service).toLowerCase().includes(searchRecurring.toLowerCase())
  );
  const totalPagesRecurring = Math.ceil(filteredRecurring.length / ITEMS_PER_PAGE);
  const paginatedRecurring = filteredRecurring.slice(
    (pageRecurring - 1) * ITEMS_PER_PAGE,
    pageRecurring * ITEMS_PER_PAGE
  );

  // Helper to handle search change & reset page
  const handleSearchServices = (val: string) => {
    setSearchServices(val);
    setPageServices(1);
  };
  const handleSearchRecurring = (val: string) => {
    setSearchRecurring(val);
    setPageRecurring(1);
  };

  // Format month name for headers display
  const formatMonthName = (mStr: string) => {
    if (!mStr || typeof mStr !== "string") return "";
    const parts = mStr.split("-");
    if (parts.length < 2) return mStr;
    const [year, month] = parts;
    const date = new Date(Number(year), Number(month) - 1, 1);
    if (isNaN(date.getTime())) return mStr;
    return date.toLocaleString("default", { month: "long" });
  };

  // Format short month name for headers display
  const formatShortMonthName = (mStr: string | null) => {
    if (!mStr || typeof mStr !== "string") return "-";
    const parts = mStr.split("-");
    if (parts.length < 2) return "-";
    const [year, month] = parts;
    const date = new Date(Number(year), Number(month) - 1, 1);
    if (isNaN(date.getTime())) return "-";
    return date.toLocaleString("default", { month: "short" });
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      {/* Cost by Service */}
      <Card className="flex flex-col h-full border border-muted/40 shadow-sm bg-card/60 backdrop-blur-md">
        <CardHeader className="pb-3">
          <CardTitle className="text-lg font-semibold tracking-tight">
            Cost by Service ({effectiveMonth ? formatMonthName(effectiveMonth) : (selectedMonth ? formatMonthName(selectedMonth) : "Latest Month")})
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col flex-1 pb-4">
          {/* Search Input */}
          <div className="relative mb-3">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <input
              type="text"
              placeholder="Search services..."
              value={searchServices}
              onChange={(e) => handleSearchServices(e.target.value)}
              className="w-full bg-background pl-8 pr-3 py-1.5 text-sm rounded-md border border-input focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-indigo-500/50"
            />
          </div>

          {/* Table Container */}
          <div className="flex-1 min-h-[360px]">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="max-w-[200px]">Service</TableHead>
                  <TableHead className="text-right whitespace-nowrap w-[100px]">
                    {prevMonth ? formatShortMonthName(prevMonth) : "Prev"}
                  </TableHead>
                  <TableHead className="text-right whitespace-nowrap w-[100px]">
                    {effectiveMonth ? formatShortMonthName(effectiveMonth) : (selectedMonth ? formatShortMonthName(selectedMonth) : "Curr")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paginatedServices.length > 0 ? (
                  paginatedServices.map((s, i) => (
                    <TableRow key={i} className="hover:bg-muted/30">
                      <TableCell className="max-w-[200px] truncate font-medium py-2.5" title={s.Service}>
                        {s.Service}
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap w-[100px] py-2.5 text-muted-foreground text-xs font-medium">
                        ${s.PreviousCost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </TableCell>
                      <TableCell className="text-right font-semibold whitespace-nowrap w-[100px] py-2.5 text-xs">
                        ${s.CurrentCost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </TableCell>
                    </TableRow>
                  ))
                ) : (
                  <TableRow>
                    <TableCell colSpan={3} className="text-center text-muted-foreground py-8">
                      No services found
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>

          {/* Pagination Controls */}
          <div className="flex items-center justify-between mt-4 pt-3 border-t border-muted/30">
            <div className="text-xs text-muted-foreground">
              {filteredServices.length > 0 ? (
                `Showing ${(pageServices - 1) * ITEMS_PER_PAGE + 1}-${Math.min(pageServices * ITEMS_PER_PAGE, filteredServices.length)} of ${filteredServices.length}`
              ) : (
                "0-0 of 0"
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPageServices((p) => Math.max(1, p - 1))}
                disabled={pageServices === 1}
                className="p-1 rounded border border-muted/30 hover:bg-muted/50 disabled:opacity-40 transition-colors cursor-pointer"
              >
                <ChevronLeft size={16} />
              </button>
              <span className="text-xs font-medium min-w-[32px] text-center">
                {pageServices} / {totalPagesServices || 1}
              </span>
              <button
                onClick={() => setPageServices((p) => Math.min(totalPagesServices, p + 1))}
                disabled={pageServices === totalPagesServices || totalPagesServices === 0}
                className="p-1 rounded border border-muted/30 hover:bg-muted/50 disabled:opacity-40 transition-colors cursor-pointer"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Service Usage Frequency */}
      <Card className="flex flex-col h-full border border-muted/40 shadow-sm bg-card/60 backdrop-blur-md">
        <CardHeader className="pb-3">
          <CardTitle className="text-lg font-semibold tracking-tight">Service Usage Frequency</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col flex-1 pb-4">
          {/* Search Input */}
          <div className="relative mb-3">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <input
              type="text"
              placeholder="Search usage..."
              value={searchRecurring}
              onChange={(e) => handleSearchRecurring(e.target.value)}
              className="w-full bg-background pl-8 pr-3 py-1.5 text-sm rounded-md border border-input focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-indigo-500/50"
            />
          </div>

          {/* Table Container */}
          <div className="flex-1 min-h-[360px]">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="max-w-[150px]">Service</TableHead>
                  <TableHead className="whitespace-nowrap w-[60px]">Months</TableHead>
                  <TableHead className="w-[120px]">Type</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paginatedRecurring.length > 0 ? (
                  paginatedRecurring.map((r, i) => (
                    <TableRow key={i} className="hover:bg-muted/30">
                      <TableCell className="max-w-[150px] truncate font-medium py-2.5" title={r.Service}>
                        {r.Service}
                      </TableCell>
                      <TableCell className="whitespace-nowrap w-[60px] py-2.5 text-muted-foreground font-medium">
                        {r["Months Active"] ?? (r as any)["Active Months"] ?? "-"}
                      </TableCell>
                      <TableCell className="w-[120px] py-2.5">
                        <Badge
                          variant="secondary"
                          className={`font-semibold text-xs px-2 py-0.5 border ${
                            r.Classification === "Recurring"
                              ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300"
                              : r.Classification === "Occasional"
                                ? "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300"
                                : "bg-slate-50 text-slate-600 border-slate-200  "
                          }`}
                        >
                          {r.Classification}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))
                ) : (
                  <TableRow>
                    <TableCell colSpan={3} className="text-center text-muted-foreground py-8">
                      No services found
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>

          {/* Pagination Controls */}
          <div className="flex items-center justify-between mt-4 pt-3 border-t border-muted/30">
            <div className="text-xs text-muted-foreground">
              {filteredRecurring.length > 0 ? (
                `Showing ${(pageRecurring - 1) * ITEMS_PER_PAGE + 1}-${Math.min(pageRecurring * ITEMS_PER_PAGE, filteredRecurring.length)} of ${filteredRecurring.length}`
              ) : (
                "0-0 of 0"
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPageRecurring((p) => Math.max(1, p - 1))}
                disabled={pageRecurring === 1}
                className="p-1 rounded border border-muted/30 hover:bg-muted/50 disabled:opacity-40 transition-colors cursor-pointer"
              >
                <ChevronLeft size={16} />
              </button>
              <span className="text-xs font-medium min-w-[32px] text-center">
                {pageRecurring} / {totalPagesRecurring || 1}
              </span>
              <button
                onClick={() => setPageRecurring((p) => Math.min(totalPagesRecurring, p + 1))}
                disabled={pageRecurring === totalPagesRecurring || totalPagesRecurring === 0}
                className="p-1 rounded border border-muted/30 hover:bg-muted/50 disabled:opacity-40 transition-colors cursor-pointer"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

