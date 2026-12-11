import React, { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  Server,
  Database,
  Cloud,
  HardDrive,
  Cpu,
  Layers,
  Network,
  ShieldCheck,
  Search,
  Filter,
  ArrowUpDown,
  RefreshCw,
  LayoutGrid,
  BarChart3,
  ExternalLink,
  Boxes,
  Terminal,
  Activity,
  Globe,
  ArrowUpRight,
  ArrowDownRight,
  Minus,
} from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Navbar } from '@/components/Navbar';

interface InventoryItem {
  id: string;
  name: string;
  cloud: 'aws' | 'azure' | 'gcp';
  service: string;
  resourceGroupOrRegion: string;
  accountOrSubscription: string;
  accountOrSubscriptionId: string;
  month: string;
  cost: number;
  previousCost?: number;
  momChangePercent?: number;
  status: string;
  category: string;
  privateIp?: string | null;
  publicIp?: string | null;
  sizeOrType?: string | null;
  powerState?: string | null;
  os?: string | null;
  vpcOrVnet?: string | null;
}

interface InventoryResponse {
  success: boolean;
  count: number;
  summary: {
    totalAssets: number;
    vmsWithIpCount?: number;
    totalMonthlyCost: number;
    distinctResourceGroupsCount: number;
    awsAssetsCount: number;
    azureAssetsCount: number;
    gcpAssetsCount?: number;
    categoryCounts: Record<string, number>;
  };
  data: InventoryItem[];
}

const fmtCurrency = (n: number) =>
  `$${Number(n || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

export function ResourceInventoryPage() {
  const [data, setData] = useState<InventoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [cloudFilter, setCloudFilter] = useState<'all' | 'aws' | 'azure' | 'gcp'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [sortField, setSortField] = useState<'cost' | 'name' | 'service'>('cost');
  const [sortAsc, setSortAsc] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 25;

  const fetchInventory = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/inventory?cloud=${cloudFilter}`);
      if (!res.ok) {
        throw new Error(`Failed to load inventory (HTTP ${res.status})`);
      }
      const json: InventoryResponse = await res.json();
      setData(json);
    } catch (err: any) {
      console.error('Failed to fetch resource inventory:', err);
      setError(err.message || 'Error connecting to inventory API');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchInventory();
  }, [cloudFilter]);

  const items = useMemo(() => {
    if (!data?.data) return [];
    let list = [...data.data];

    if (categoryFilter !== 'all') {
      list = list.filter((i) => i.category === categoryFilter);
    }

    if (searchTerm.trim()) {
      const q = searchTerm.trim().toLowerCase();
      list = list.filter((i) => {
        return (
          (i.name || '').toLowerCase().includes(q) ||
          (i.service || '').toLowerCase().includes(q) ||
          (i.resourceGroupOrRegion || '').toLowerCase().includes(q) ||
          (i.accountOrSubscription || '').toLowerCase().includes(q) ||
          (i.accountOrSubscriptionId || '').toLowerCase().includes(q) ||
          (i.category || '').toLowerCase().includes(q) ||
          (i.powerState || '').toLowerCase().includes(q) ||
          (i.status || '').toLowerCase().includes(q) ||
          (i.os || '').toLowerCase().includes(q) ||
          (Boolean(i.privateIp) && String(i.privateIp).toLowerCase().includes(q)) ||
          (Boolean(i.publicIp) && String(i.publicIp).toLowerCase().includes(q)) ||
          (Boolean(i.sizeOrType) && String(i.sizeOrType).toLowerCase().includes(q)) ||
          (Boolean(i.vpcOrVnet) && String(i.vpcOrVnet).toLowerCase().includes(q))
        );
      });
    }

    list.sort((a, b) => {
      let cmp = 0;
      if (sortField === 'cost') cmp = a.cost - b.cost;
      else if (sortField === 'name') cmp = a.name.localeCompare(b.name);
      else if (sortField === 'service') cmp = a.service.localeCompare(b.service);
      return sortAsc ? cmp : -cmp;
    });

    return list;
  }, [data, categoryFilter, searchTerm, sortField, sortAsc]);

  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const paginatedItems = items.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const categories = useMemo(() => {
    if (!data?.summary?.categoryCounts) return [];
    return Object.keys(data.summary.categoryCounts);
  }, [data]);

  const toggleSort = (field: 'cost' | 'name' | 'service') => {
    if (sortField === field) {
      setSortAsc(!sortAsc);
    } else {
      setSortField(field);
      setSortAsc(false);
    }
  };

  return (
    <div className="min-h-screen bg-background bg-finops-grid text-foreground font-sans antialiased">
      <Navbar activeProvider="aws" />

      <main className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        {/* Page Header */}
        <div className="obscura-in overflow-hidden rounded-2xl border border-border bg-white shadow-[0_8px_30px_-14px_rgba(79,70,229,0.18)]">
          <div className="h-2 w-full obscura-ribbed" />
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 px-5 py-4">
            <div>
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl obscura-aura text-white shadow-sm">
                  <Boxes className="h-5 w-5" />
                </div>
                <div>
                  <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-foreground">
                    Asset &amp; Resource Inventory
                  </h1>
                  <p className="text-xs text-muted-foreground">
                    Consolidated multi-cloud resource tracking with live IP addresses, VM sizes, and power states
                  </p>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={fetchInventory}
                disabled={loading}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-xl bg-[#121118] text-white hover:bg-[#232030] transition-colors cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh Live Data</span>
              </button>
            </div>
          </div>
        </div>

        {/* Top Summary KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          <Card className="p-5 border border-border bg-white rounded-xl shadow-xs">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  Total Tracked Assets
                </p>
                <h3 className="text-2xl sm:text-3xl font-extrabold text-foreground tracking-tight mt-1">
                  {data?.summary?.totalAssets || 0}
                </h3>
                <p className="text-xs text-muted-foreground mt-1 flex flex-wrap items-center gap-1.5 font-medium">
                  <span className="text-amber-600 dark:text-amber-400">AWS: {data?.summary?.awsAssetsCount || 0}</span>
                  <span>·</span>
                  <span className="text-blue-600 dark:text-blue-400">Azure: {data?.summary?.azureAssetsCount || 0}</span>
                  <span>·</span>
                  <span className="text-emerald-600 dark:text-emerald-400">GCP: {data?.summary?.gcpAssetsCount || 0}</span>
                </p>
              </div>
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-400">
                <Boxes className="h-6 w-6" />
              </div>
            </div>
          </Card>

          <Card className="p-5 border border-border bg-white rounded-xl shadow-xs">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  Compute with IP Details
                </p>
                <h3 className="text-2xl sm:text-3xl font-extrabold text-foreground tracking-tight mt-1">
                  {data?.summary?.vmsWithIpCount || 0}
                </h3>
                <p className="text-xs text-muted-foreground mt-1">Enriched VM network configs</p>
              </div>
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-violet-50 text-violet-600 dark:bg-violet-950/50 dark:text-violet-400">
                <Network className="h-6 w-6" />
              </div>
            </div>
          </Card>

          <Card className="p-5 border border-border bg-white rounded-xl shadow-xs">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  Resource Groups &amp; Scopes
                </p>
                <h3 className="text-2xl sm:text-3xl font-extrabold text-foreground tracking-tight mt-1">
                  {data?.summary?.distinctResourceGroupsCount || 0}
                </h3>
                <p className="text-xs text-muted-foreground mt-1">Deployment boundaries</p>
              </div>
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-50 text-amber-600 dark:bg-amber-950/50 dark:text-amber-400">
                <Layers className="h-6 w-6" />
              </div>
            </div>
          </Card>
        </div>

        {/* Filter & Search Bar */}
        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4 bg-white p-4 rounded-xl border border-border shadow-xs">
          {/* Cloud Toggle Pills */}
          <div className="flex items-center gap-1.5 bg-muted/80 p-1 rounded-lg">
            <button
              onClick={() => { setCloudFilter('all'); setCurrentPage(1); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all cursor-pointer ${
                cloudFilter === 'all'
                  ? 'bg-white text-foreground shadow-xs'
                  : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              All Clouds
            </button>
            <button
              onClick={() => { setCloudFilter('aws'); setCurrentPage(1); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all cursor-pointer ${
                cloudFilter === 'aws'
                  ? 'bg-white text-amber-600 dark:text-amber-400 shadow-xs'
                  : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              AWS Only
            </button>
            <button
              onClick={() => { setCloudFilter('azure'); setCurrentPage(1); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all cursor-pointer ${
                cloudFilter === 'azure'
                  ? 'bg-white text-sky-600 dark:text-sky-400 shadow-xs'
                  : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Azure Only
            </button>
            <button
              onClick={() => { setCloudFilter('gcp'); setCurrentPage(1); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all cursor-pointer ${
                cloudFilter === 'gcp'
                  ? 'bg-white text-blue-600 dark:text-blue-400 shadow-xs'
                  : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              GCP Only
            </button>
          </div>

          {/* Category Dropdown & Search */}
          <div className="flex flex-1 items-center gap-3 max-w-xl">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="text"
                placeholder="Search by resource, IP address (e.g. 10.0.x), size, service..."
                value={searchTerm}
                onChange={(e) => { setSearchTerm(e.target.value); setCurrentPage(1); }}
                className="w-full pl-9 pr-4 py-2 text-xs rounded-lg bg-slate-50  border border-slate-200  text-foreground placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {categories.length > 0 && (
              <select
                value={categoryFilter}
                onChange={(e) => { setCategoryFilter(e.target.value); setCurrentPage(1); }}
                className="px-3 py-2 text-xs font-medium rounded-lg bg-slate-50  border border-slate-200  text-slate-700  focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
              >
                <option value="all">All Categories</option>
                {categories.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            )}
          </div>
        </div>

        {/* Data Table */}
        <div className="border border-border rounded-xl overflow-hidden bg-white shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50/80 /50 text-muted-foreground font-semibold border-b border-border uppercase tracking-wider text-[11px]">
                <tr>
                  <th className="py-3.5 px-4 cursor-pointer" onClick={() => toggleSort('name')}>
                    <div className="flex items-center gap-1.5">
                      <span>Resource Name</span>
                      <ArrowUpDown className="w-3.5 h-3.5" />
                    </div>
                  </th>
                  <th className="py-3.5 px-4">Cloud</th>
                  <th className="py-3.5 px-4">IP Address (Private / Public)</th>
                  <th className="py-3.5 px-4">Size &amp; OS</th>
                  <th className="py-3.5 px-4 cursor-pointer" onClick={() => toggleSort('service')}>
                    <div className="flex items-center gap-1.5">
                      <span>Service &amp; Category</span>
                      <ArrowUpDown className="w-3.5 h-3.5" />
                    </div>
                  </th>
                  <th className="py-3.5 px-4">Resource Group / Region</th>
                  <th className="py-3.5 px-4 text-right">
                    <span>Last Month Spend</span>
                  </th>
                  <th className="py-3.5 px-4 text-right cursor-pointer" onClick={() => toggleSort('cost')}>
                    <div className="flex items-center justify-end gap-1.5">
                      <span>Monthly Spend</span>
                      <ArrowUpDown className="w-3.5 h-3.5" />
                    </div>
                  </th>
                  <th className="py-3.5 px-4 text-right">
                    <span>MoM Variance</span>
                  </th>
                  <th className="py-3.5 px-4 text-center">Power State</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {loading ? (
                  <tr>
                    <td colSpan={10} className="text-center py-12 text-slate-500">
                      <div className="flex flex-col items-center justify-center gap-2">
                        <RefreshCw className="w-6 h-6 animate-spin text-indigo-500" />
                        <span>Querying live resources, IPs, and compute sizes...</span>
                      </div>
                    </td>
                  </tr>
                ) : paginatedItems.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="text-center py-12 text-slate-500">
                      No assets found matching your search and filter criteria.
                    </td>
                  </tr>
                ) : (
                  paginatedItems.map((item) => {
                    const isRunning =
                      item.powerState?.toLowerCase().includes('running') ||
                      item.status?.toLowerCase().includes('running') ||
                      item.status === 'ACTIVE';

                    return (
                      <tr
                        key={item.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="py-3.5 px-4 font-semibold text-foreground max-w-xs truncate">
                          <div>{item.name}</div>
                          {item.vpcOrVnet && (
                            <div className="text-[10px] text-slate-400 font-mono flex items-center gap-1 mt-0.5">
                              <Network className="w-3 h-3 text-slate-400" />
                              <span>{item.vpcOrVnet}</span>
                            </div>
                          )}
                        </td>

                        <td className="py-3.5 px-4">
                          {item.cloud === 'aws' ? (
                            <Badge className="bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/30 text-[10px] font-bold">
                              AWS
                            </Badge>
                          ) : item.cloud === 'azure' ? (
                            <Badge className="bg-sky-500/10 text-sky-700 dark:text-sky-400 border border-sky-500/30 text-[10px] font-bold">
                              Azure
                            </Badge>
                          ) : (
                            <Badge className="bg-blue-500/10 text-blue-700 dark:text-blue-400 border border-blue-500/30 text-[10px] font-bold">
                              GCP
                            </Badge>
                          )}
                        </td>

                        {/* IP Address Details */}
                        <td className="py-3.5 px-4 font-mono text-xs">
                          {item.privateIp ? (
                            <div>
                              <div className="flex items-center gap-1.5 text-slate-800 ">
                                <span className="text-[10px] uppercase font-bold text-slate-400">Priv:</span>
                                <span>{item.privateIp}</span>
                              </div>
                              {item.publicIp && (
                                <div className="flex items-center gap-1.5 text-indigo-600 dark:text-indigo-400 text-[11px] mt-0.5">
                                  <Globe className="w-3 h-3" />
                                  <span>{item.publicIp}</span>
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-400 text-[11px]">—</span>
                          )}
                        </td>

                        {/* Size & OS */}
                        <td className="py-3.5 px-4">
                          {item.sizeOrType ? (
                            <div>
                              <div className="font-semibold text-slate-800  font-mono text-[11px]">
                                {item.sizeOrType}
                              </div>
                              {item.os && (
                                <div className="text-[10px] text-slate-400 truncate max-w-[120px]">{item.os}</div>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-400 text-[11px]">—</span>
                          )}
                        </td>

                        <td className="py-3.5 px-4">
                          <div className="font-medium text-slate-800 ">{item.service}</div>
                          <div className="text-[10px] text-slate-400 ">{item.category}</div>
                        </td>

                        <td className="py-3.5 px-4 font-mono text-slate-600  max-w-xs truncate text-[11px]">
                          <div>{item.resourceGroupOrRegion}</div>
                          {item.accountOrSubscription && (
                            <div className="text-[10px] text-muted-foreground mt-0.5 truncate font-sans">
                              {item.cloud === 'azure' ? (
                                <Link
                                  to={`/azure/subscriptions/${encodeURIComponent((item.accountOrSubscriptionId || item.accountOrSubscription).replace(/^\/?subscriptions\//i, ''))}${item.month ? `?month=${encodeURIComponent(item.month)}` : ''}`}
                                  className="hover:text-sky-600 dark:hover:text-sky-400 hover:underline transition-colors"
                                  title={`View Subscription: ${item.accountOrSubscription}`}
                                >
                                  {item.accountOrSubscription}
                                </Link>
                              ) : item.cloud === 'aws' ? (
                                <Link
                                  to={`/linked-accounts/${encodeURIComponent(item.accountOrSubscriptionId || item.accountOrSubscription)}?account=account-1${item.month ? `&month=${encodeURIComponent(item.month)}` : ''}`}
                                  className="hover:text-amber-600 dark:hover:text-amber-400 hover:underline transition-colors"
                                  title={`View Linked Account: ${item.accountOrSubscription}`}
                                >
                                  {item.accountOrSubscription}
                                </Link>
                              ) : (
                                <span>{item.accountOrSubscription}</span>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="py-3.5 px-4 text-right font-mono text-muted-foreground">
                          {item.previousCost !== undefined && item.previousCost > 0 ? fmtCurrency(item.previousCost) : '—'}
                        </td>

                        <td className="py-3.5 px-4 text-right font-mono font-bold text-foreground">
                          {item.cost > 0 ? fmtCurrency(item.cost) : 'Included'}
                        </td>

                        <td className="py-3.5 px-4 text-right font-mono">
                          {item.momChangePercent !== undefined ? (
                            <span
                              className={`inline-flex items-center gap-0.5 text-xs font-semibold ${
                                item.momChangePercent > 0
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : item.momChangePercent < 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-slate-500'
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
                          ) : (
                            <span className="text-slate-400 text-xs">—</span>
                          )}
                        </td>

                        <td className="py-3.5 px-4 text-center">
                          <Badge
                            className={`text-[10px] ${
                              isRunning
                                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30'
                                : 'bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-500/30'
                            }`}
                          >
                            <span className={`inline-block w-1.5 h-1.5 rounded-full mr-1.5 ${isRunning ? 'bg-emerald-500' : 'bg-rose-500'}`}></span>
                            {item.powerState || item.status}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer */}
          {!loading && items.length > 0 && (
            <div className="flex items-center justify-between px-4 py-3 border-t border-border bg-slate-50/50  text-xs text-slate-500">
              <div>
                Showing {(currentPage - 1) * pageSize + 1} to {Math.min(currentPage * pageSize, items.length)} of {items.length} assets
              </div>
              <div className="flex items-center gap-1">
                <button
                  disabled={currentPage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1 rounded border border-slate-200  disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Previous
                </button>
                <span className="px-2 font-medium">Page {currentPage} of {totalPages}</span>
                <button
                  disabled={currentPage >= totalPages}
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  className="px-3 py-1 rounded border border-slate-200  disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
