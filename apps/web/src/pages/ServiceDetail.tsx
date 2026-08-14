import { useParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { useAuth } from '../lib/auth';
import { StatusBadge } from '../components/StatusBadge';
import { JobLogs } from '../components/JobLogs';
import { CardSkeleton } from '../components/Skeleton';
import {
  ArrowLeft,
  Play,
  Square,
  RotateCcw,
  Trash2,
  Key,
  Eye,
  EyeOff,
  Copy,
  TerminalSquare,
  Cpu,
  HardDrive,
  MemoryStick,
  RefreshCw,
  Save,
  Upload,
  Puzzle,
  Search,
  X,
  ChevronDown,
  ChevronRight,
  MapPin,
  UserCheck,
  Plus,
  Gift,
  Wrench,
  Database,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { useState, useRef, Suspense, useEffect } from 'react';
import clsx from 'clsx';
import { Terminal } from '../components/Terminal';
import { ApexGitPanel } from '../components/service-detail/ApexGitPanel';
import { ApexLifecyclePanel } from '../components/service-detail/ApexLifecyclePanel';
import { ApexWorkspacesPanel } from '../components/service-detail/ApexWorkspacesPanel';
import { ApexBackupPanel } from '../components/service-detail/ApexBackupPanel';
import { ApexHealthPanel } from '../components/service-detail/ApexHealthPanel';
import { ApexLogsPanel } from '../components/service-detail/ApexLogsPanel';
import { ApexSecurityPanel } from '../components/service-detail/ApexSecurityPanel';
import { ServiceLogsPanel } from '../components/service-detail/ServiceLogsPanel';
import { ServiceTasksPanel } from '../components/service-detail/ServiceTasksPanel';
import { ServiceMetricsPanel } from '../components/service-detail/ServiceMetricsPanel';
import { AppPanel } from '../components/service-detail/AppPanel';

function isGameServerService(service: {
  catalogSlug: string;
  config?: Record<string, unknown> | null;
}): boolean {
  if (service.catalogSlug === 'game-server') return true;
  if (service.catalogSlug === 'imported-vm') {
    return (
      service.config?.service_type === 'minecraft' || typeof service.config?.game_type === 'string'
    );
  }
  return false;
}

function isMinecraftService(service: {
  catalogSlug: string;
  config?: Record<string, unknown> | null;
}): boolean {
  if (service.catalogSlug === 'game-server') {
    return (
      typeof service.config?.game_type === 'string' &&
      (service.config.game_type as string).startsWith('minecraft-')
    );
  }
  if (service.catalogSlug === 'imported-vm') {
    return (
      service.config?.service_type === 'minecraft' ||
      (typeof service.config?.game_type === 'string' &&
        (service.config.game_type as string).startsWith('minecraft-'))
    );
  }
  return false;
}

function isApexService(service: { catalogSlug: string }): boolean {
  return service.catalogSlug === 'apex';
}

function isAppService(service: { catalogSlug: string }): boolean {
  return service.catalogSlug === 'app';
}

function ResourceEditor({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [vmConfig, setVmConfig] = useState<{
    cores: number;
    memory: number;
    disks: { id: string; size: number }[];
    status: string;
  } | null>(null);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ cores: 0, memory: 0, diskSize: 0 });
  const [syncing, setSyncing] = useState(false);
  const [saving, setSaving] = useState(false);

  const syncConfig = async () => {
    setSyncing(true);
    try {
      const res = await api.post<{ vmConfig: any }>(`/services/${serviceId}/sync`);
      setVmConfig(res.vmConfig);
      setForm({
        cores: res.vmConfig.cores,
        memory: res.vmConfig.memory,
        diskSize: Math.round((res.vmConfig.disks?.[0]?.size || 0) / 1073741824),
      });
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSyncing(false);
    }
  };

  useEffect(() => {
    syncConfig();
  }, [serviceId]);

  const saveResources = async () => {
    setSaving(true);
    try {
      await api.put(`/services/${serviceId}/resources`, form);
      toast.success(t('services.resourcesUpdated'));
      setEditing(false);
      await syncConfig();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
          {t('services.resources')}
        </h2>
        <div className="flex gap-2">
          <button
            onClick={syncConfig}
            disabled={syncing}
            className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800"
            title={t('services.syncFromProxmox')}
          >
            <RefreshCw className={`w-4 h-4 text-gray-500 ${syncing ? 'animate-spin' : ''}`} />
          </button>
          {!editing && vmConfig && (
            <button
              onClick={() => setEditing(true)}
              className="text-xs text-brand-600 hover:text-brand-500"
            >
              {t('services.edit')}
            </button>
          )}
        </div>
      </div>
      {!vmConfig ? (
        <p className="text-sm text-gray-400">{t('common.loading')}</p>
      ) : editing ? (
        <div className="space-y-3">
          <div>
            <label className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 mb-1">
              <Cpu className="w-4 h-4" /> {t('services.cpuCores')}
            </label>
            <input
              type="number"
              min={1}
              max={32}
              value={form.cores}
              onChange={(e) => setForm((f) => ({ ...f, cores: parseInt(e.target.value) || 1 }))}
              className="w-full px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
            />
          </div>
          <div>
            <label className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 mb-1">
              <MemoryStick className="w-4 h-4" /> {t('services.memoryMb')}
            </label>
            <input
              type="number"
              min={512}
              max={65536}
              step={512}
              value={form.memory}
              onChange={(e) => setForm((f) => ({ ...f, memory: parseInt(e.target.value) || 512 }))}
              className="w-full px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
            />
          </div>
          <div>
            <label className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 mb-1">
              <HardDrive className="w-4 h-4" /> {t('services.diskGb')}
            </label>
            <input
              type="number"
              min={form.diskSize}
              max={2000}
              value={form.diskSize}
              onChange={(e) => setForm((f) => ({ ...f, diskSize: parseInt(e.target.value) || 10 }))}
              className="w-full px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
            />
          </div>
          <div className="flex gap-2 pt-2">
            <button
              onClick={saveResources}
              disabled={saving}
              className="flex items-center gap-1 px-3 py-1.5 text-sm bg-brand-600 text-white rounded-lg hover:bg-brand-700 disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" /> {saving ? t('common.saving') : t('common.save')}
            </button>
            <button
              onClick={() => setEditing(false)}
              className="px-3 py-1.5 text-sm text-gray-500 hover:text-gray-700"
            >
              {t('common.cancel')}
            </button>
          </div>
        </div>
      ) : (
        <dl className="space-y-3 text-sm">
          <div className="flex justify-between">
            <dt className="flex items-center gap-2 text-gray-500 dark:text-gray-400">
              <Cpu className="w-4 h-4" /> {t('services.cpu')}
            </dt>
            <dd className="text-gray-900 dark:text-white">
              {vmConfig.cores} {t('services.cores')}
            </dd>
          </div>
          <div className="flex justify-between">
            <dt className="flex items-center gap-2 text-gray-500 dark:text-gray-400">
              <MemoryStick className="w-4 h-4" /> {t('services.memory')}
            </dt>
            <dd className="text-gray-900 dark:text-white">{vmConfig.memory} MB</dd>
          </div>
          {vmConfig.disks?.map((d: any) => (
            <div key={d.id} className="flex justify-between">
              <dt className="flex items-center gap-2 text-gray-500 dark:text-gray-400">
                <HardDrive className="w-4 h-4" /> {d.id}
              </dt>
              <dd className="text-gray-900 dark:text-white">
                {Math.round(d.size / 1073741824)} GB
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

// --- Game-server plugin/mod management panel ---
//
// Lets users browse the Spiget / Modrinth catalog and install plugins onto a
// running game-server VM after the initial deploy. Hits the orchestrator's
// /services/:id/plugins endpoints which SSH to the VM and curl the jar in.

type PluginSource = 'spiget' | 'modrinth';
type RemoteHit = { value: string; label: string; sub?: string; source?: PluginSource };

async function spigetSearch(q: string): Promise<RemoteHit[]> {
  const query = q.trim();
  if (!query) return [];
  const fields = 'id,name,tag';
  const seen = new Set<string>();
  const out: RemoteHit[] = [];
  const push = (d: { id: number; name: string; tag?: string }) => {
    const key = String(d.id);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ value: key, label: d.name, sub: d.tag });
  };
  const reqs: Promise<Response>[] = [
    fetch(
      `https://api.spiget.org/v2/search/resources/${encodeURIComponent(query)}?size=20&fields=${fields}&field=name`
    ),
    fetch(
      `https://api.spiget.org/v2/search/resources/${encodeURIComponent(query)}?size=20&fields=${fields}&field=tag`
    ),
  ];
  if (/^\d+$/.test(query)) {
    reqs.push(fetch(`https://api.spiget.org/v2/resources/${query}?fields=${fields}`));
  }
  const results = await Promise.allSettled(reqs);
  for (const r of results) {
    if (r.status !== 'fulfilled' || !r.value.ok) continue;
    try {
      const data = await r.value.json();
      if (Array.isArray(data)) data.forEach(push);
      else if (data && typeof data === 'object' && 'id' in data) push(data);
    } catch {
      /* ignore */
    }
  }
  return out.slice(0, 30);
}

async function modrinthSearch(q: string): Promise<RemoteHit[]> {
  const query = q.trim();
  if (!query) return [];
  // Inner array = OR — match either Fabric/Forge mods OR Bukkit/Paper plugins
  // (EssentialsX, LuckPerms, etc are listed on Modrinth as project_type=plugin).
  const facets = encodeURIComponent('[["project_type:mod","project_type:plugin"]]');
  const r = await fetch(
    `https://api.modrinth.com/v2/search?query=${encodeURIComponent(query)}&facets=${facets}&limit=20`
  );
  if (!r.ok) return [];
  const data = (await r.json()) as {
    hits: Array<{ slug: string; title: string; description?: string; project_type?: string }>;
  };
  return (data.hits || []).map((h) => ({
    value: h.slug,
    label: h.title,
    sub: h.project_type ? `[${h.project_type}] ${h.description ?? ''}` : h.description,
  }));
}

// Default suggestions when the search box is empty — most-downloaded items
// from each catalog so the user has somewhere to start without having to
// know what to type.
async function spigetPopular(): Promise<RemoteHit[]> {
  const r = await fetch(
    'https://api.spiget.org/v2/resources?size=20&sort=-downloads&fields=id,name,tag'
  );
  if (!r.ok) return [];
  const data = (await r.json()) as Array<{ id: number; name: string; tag?: string }>;
  return data.map((d) => ({ value: String(d.id), label: d.name, sub: d.tag }));
}

async function modrinthPopular(): Promise<RemoteHit[]> {
  const facets = encodeURIComponent('[["project_type:mod","project_type:plugin"]]');
  const r = await fetch(
    `https://api.modrinth.com/v2/search?index=downloads&limit=20&facets=${facets}`
  );
  if (!r.ok) return [];
  const data = (await r.json()) as {
    hits: Array<{ slug: string; title: string; description?: string; project_type?: string }>;
  };
  return (data.hits || []).map((h) => ({
    value: h.slug,
    label: h.title,
    sub: h.project_type ? `[${h.project_type}] ${h.description ?? ''}` : h.description,
  }));
}

function GamePluginsPanel({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [installed, setInstalled] = useState<Array<{ filename: string; sizeBytes: number }> | null>(
    null
  );
  const [loadingList, setLoadingList] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<RemoteHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [popular, setPopular] = useState<RemoteHit[] | null>(null);

  const refresh = async () => {
    setLoadingList(true);
    try {
      const res = await api.get<{ plugins: Array<{ filename: string; sizeBytes: number }> }>(
        `/services/${serviceId}/plugins`
      );
      setInstalled(res.plugins);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    refresh();
  }, [serviceId]);

  const tag = (rs: RemoteHit[], src: PluginSource): RemoteHit[] =>
    rs.map((r) => ({ ...r, source: src }));

  // Lazy-load popular items from BOTH catalogs the first time the search panel opens.
  useEffect(() => {
    if (!searchOpen) return;
    if (popular !== null) return;
    let cancelled = false;
    (async () => {
      const [s, m] = await Promise.allSettled([spigetPopular(), modrinthPopular()]);
      if (cancelled) return;
      const merged: RemoteHit[] = [
        ...(s.status === 'fulfilled' ? tag(s.value, 'spiget') : []),
        ...(m.status === 'fulfilled' ? tag(m.value, 'modrinth') : []),
      ];
      setPopular(merged);
    })();
    return () => {
      cancelled = true;
    };
  }, [searchOpen]);

  // Live unified search across both APIs.
  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const [s, m] = await Promise.allSettled([spigetSearch(query), modrinthSearch(query)]);
        if (cancelled) return;
        const merged: RemoteHit[] = [
          ...(s.status === 'fulfilled' ? tag(s.value, 'spiget') : []),
          ...(m.status === 'fulfilled' ? tag(m.value, 'modrinth') : []),
        ];
        setResults(merged);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  const displayed: RemoteHit[] = query.trim() ? results : popular || [];
  const popularLoading = !query.trim() && popular === null && searchOpen;

  const install = async (hit: RemoteHit) => {
    if (!hit.source) return;
    setInstallingId(`${hit.source}:${hit.value}`);
    try {
      await api.post(`/services/${serviceId}/plugins`, { source: hit.source, id: hit.value });
      toast.success(
        t('services.pluginInstalled', {
          name: hit.label,
          defaultValue: `Installed ${hit.label} — restarting…`,
        })
      );
      await refresh();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setInstallingId(null);
    }
  };

  const uninstall = async (filename: string) => {
    if (
      !confirm(
        t('services.confirmPluginRemove', {
          name: filename,
          defaultValue: `Remove ${filename}? The server will restart.`,
        })
      )
    )
      return;
    try {
      await api.del(`/services/${serviceId}/plugins/${encodeURIComponent(filename)}`);
      toast.success(t('services.pluginRemoved', { defaultValue: 'Removed — restarting…' }));
      await refresh();
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  const uninstallAll = async () => {
    if (
      !confirm(
        t('services.confirmPluginRemoveAll', {
          defaultValue: 'Remove ALL installed plugins? The server will restart.',
        })
      )
    )
      return;
    try {
      await api.del(`/services/${serviceId}/plugins`);
      toast.success(
        t('services.pluginsAllRemoved', { defaultValue: 'All plugins removed — restarting…' })
      );
      await refresh();
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white">
          <Puzzle className="w-5 h-5" />{' '}
          {t('services.pluginsTitle', { defaultValue: 'Plugins / Mods' })}
        </h2>
        <button
          onClick={refresh}
          disabled={loadingList}
          className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800"
          title={t('common.refresh', { defaultValue: 'Refresh' })}
        >
          <RefreshCw className={`w-4 h-4 text-gray-500 ${loadingList ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Installed list */}
      <div className="mb-6">
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300">
            {t('services.installedPlugins', { defaultValue: 'Installed' })}
            {installed && <span className="ml-1 text-gray-400">({installed.length})</span>}
          </h3>
          {installed && installed.length > 0 && (
            <button
              onClick={uninstallAll}
              className="flex items-center gap-1 text-xs text-red-600 hover:text-red-500"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {t('services.removeAll', { defaultValue: 'Remove all' })}
            </button>
          )}
        </div>
        {installed === null ? (
          <p className="text-sm text-gray-400">{t('common.loading')}</p>
        ) : installed.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {t('services.noPlugins', { defaultValue: 'No plugins installed yet.' })}
          </p>
        ) : (
          <ul className="space-y-1.5">
            {installed.map((p) => (
              <li
                key={p.filename}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-gray-50 dark:bg-gray-800"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-gray-900 dark:text-white truncate">{p.filename}</div>
                  <div className="text-xs text-gray-500">{(p.sizeBytes / 1024).toFixed(0)} KB</div>
                </div>
                <button
                  onClick={() => uninstall(p.filename)}
                  className="text-red-600 hover:text-red-500 p-1"
                  title={t('common.remove', { defaultValue: 'Remove' })}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Search + install — collapsible */}
      <div>
        <button
          onClick={() => setSearchOpen((v) => !v)}
          className="flex items-center gap-1 text-sm font-medium text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white mb-2"
        >
          {searchOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
          {t('services.installNew', { defaultValue: 'Browse & install' })}
        </button>
        {searchOpen && (
          <>
            <div className="relative mb-3">
              <Search className="absolute left-3 top-2.5 w-4 h-4 text-gray-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('services.pluginSearchPlaceholder', {
                  defaultValue: 'Search Spiget + Modrinth (name or ID)…',
                })}
                className="w-full pl-9 pr-3 py-2 text-sm border border-gray-300 dark:border-gray-700 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
              />
              {query && (
                <button
                  onClick={() => setQuery('')}
                  className="absolute right-2 top-2.5 text-gray-400 hover:text-gray-600"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            {!query.trim() && (
              <p className="text-xs text-gray-500 mb-2">
                {popularLoading
                  ? t('common.loading')
                  : t('services.popularPlugins', {
                      defaultValue: 'Most popular — start typing to search the full catalog',
                    })}
              </p>
            )}
            {searching && (
              <p className="text-xs text-gray-500">
                {t('common.searching', { defaultValue: 'Searching…' })}
              </p>
            )}
            {!searching && query.trim() && displayed.length === 0 && (
              <p className="text-xs text-gray-500">
                {t('common.noResults', { defaultValue: 'No results' })}
              </p>
            )}
            <ul className="space-y-1.5 max-h-80 overflow-y-auto">
              {displayed.map((r) => {
                const key = `${r.source}:${r.value}`;
                return (
                  <li
                    key={key}
                    className="flex items-start justify-between gap-2 px-3 py-2 rounded-lg bg-gray-50 dark:bg-gray-800"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-[9px] uppercase font-semibold rounded px-1 py-0.5 ${r.source === 'spiget' ? 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300' : 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300'}`}
                        >
                          {r.source}
                        </span>
                        <span className="text-sm text-gray-900 dark:text-white font-medium">
                          {r.label}
                        </span>
                      </div>
                      {r.sub && (
                        <div className="text-xs text-gray-500 line-clamp-2 mt-0.5">{r.sub}</div>
                      )}
                    </div>
                    <button
                      onClick={() => install(r)}
                      disabled={installingId !== null}
                      className="shrink-0 px-3 py-1 text-xs rounded-lg bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50"
                    >
                      {installingId === key
                        ? t('common.installing', { defaultValue: 'Installing…' })
                        : t('common.install', { defaultValue: 'Install' })}
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

// --- EssentialsX warps panel ---
//
// Shows the warps a player saved with /setwarp on a running game-server.
// Each warp is a separate yaml file under
// /opt/game-server/data/plugins/Essentials/warps/<name>.yml — the orchestrator
// reads them via SSH. If Bluemap is also installed, embed a small live map
// preview centered on the warp's coordinates via the orchestrator's reverse
// proxy at /api/services/:id/bluemap/.

interface Warp {
  name: string;
  world: string;
  x: number;
  y: number;
  z: number;
}

// Build the bluemap deeplink hash for a given warp.
// Format: #mapname:x:y:z:zoom:tilt:rotation:projection
function warpToBluemapHash(w: Warp): string {
  return `#${encodeURIComponent(w.world)}:${w.x.toFixed(0)}:${w.y.toFixed(0)}:${w.z.toFixed(0)}:2:0:0:0:perspective`;
}

function GameWarpsPanel({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [warps, setWarps] = useState<Warp[] | null>(null);
  const [hasBluemap, setHasBluemap] = useState(false);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  // Currently online players from RCON `list`. Refreshed when the panel
  // opens and after every teleport so the user sees fresh state.
  const [onlinePlayers, setOnlinePlayers] = useState<string[]>([]);
  const [selectedPlayer, setSelectedPlayer] = useState<string>('');
  const [teleporting, setTeleporting] = useState(false);
  // "Bring entities" — teleport all animals of a given type within `radius`
  // Teleport to coordinates — auto-detected from clicking the Bluemap, or
  // typed manually. Server side uses `spreadplayers ... under` so the
  // landing is always the highest solid block — never inside a wall.
  const [mapCoords, setMapCoords] = useState<{ world: string; x: number; z: number } | null>(null);
  const [tpCoords, setTpCoords] = useState(false);

  const refresh = async () => {
    setLoading(true);
    try {
      const [warpRes, playersRes] = await Promise.all([
        api.get<{ warps: Warp[]; bluemap: boolean }>(`/services/${serviceId}/warps`),
        api
          .get<{ players: string[] }>(`/services/${serviceId}/players`)
          .catch((): { players: string[] } => ({ players: [] })),
      ]);
      setWarps(warpRes.warps);
      setHasBluemap(warpRes.bluemap);
      setSelectedIdx(0);
      setOnlinePlayers(playersRes.players);
      // Default to first online player if nothing picked yet, or if the
      // previously picked player has logged out.
      if (playersRes.players.length > 0 && !playersRes.players.includes(selectedPlayer)) {
        setSelectedPlayer(playersRes.players[0]);
      } else if (playersRes.players.length === 0) {
        setSelectedPlayer('');
      }
      // Force the imperative-hash effect to wait for the new src to finish
      // navigating before poking contentWindow again. Otherwise we'd race the
      // browser's in-flight load and end up at about:blank.
      setIframeLoaded(false);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setLoading(false);
    }
  };

  // Lazy-load only when the user opens the panel — saves an SSH round-trip on
  // every page load.
  useEffect(() => {
    if (open && warps === null) refresh();
  }, [open]);

  // Auto-poll online players every 10s while the panel is open. Uses only
  // the lightweight RCON `list` call — no SSH warps re-scan. Stops when
  // the panel is collapsed or the component unmounts.
  useEffect(() => {
    if (!open || warps === null) return;
    const poll = async () => {
      try {
        const res = await api.get<{ players: string[] }>(`/services/${serviceId}/players`);
        setOnlinePlayers(res.players);
        if (res.players.length > 0 && !res.players.includes(selectedPlayer)) {
          setSelectedPlayer(res.players[0]);
        } else if (res.players.length === 0) {
          setSelectedPlayer('');
        }
      } catch {
        // ignore — network blip, next poll will retry
      }
    };
    const interval = setInterval(poll, 10_000);
    return () => clearInterval(interval);
  }, [open, warps, serviceId]);

  const worldToDimension = (world: string): 'overworld' | 'the_nether' | 'the_end' => {
    if (world.includes('nether')) return 'the_nether';
    if (world.includes('end')) return 'the_end';
    return 'overworld';
  };

  const teleportToCoords = async () => {
    if (!selectedPlayer) {
      toast.error(t('services.warpsNoPlayer', { defaultValue: 'Pick an online player first.' }));
      return;
    }
    if (!mapCoords) {
      toast.error(t('services.coordsNoMap', { defaultValue: 'Click a spot on the map first.' }));
      return;
    }
    const { x, z } = mapCoords;
    const dimension = worldToDimension(mapCoords.world);
    setTpCoords(true);
    try {
      await api.post(`/services/${serviceId}/teleport-coords`, {
        player: selectedPlayer,
        x,
        z,
        dimension,
      });
      toast.success(
        t('services.coordsTeleported', {
          defaultValue: 'Teleporting {{player}} → {{x}}, {{z}} ({{dim}})',
          player: selectedPlayer,
          x: Math.round(x),
          z: Math.round(z),
          dim: dimension,
        })
      );
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setTpCoords(false);
    }
  };

  const teleport = async (warpName: string) => {
    if (!selectedPlayer) {
      toast.error(
        t('services.warpsNoPlayer', {
          defaultValue: 'Pick an online player first.',
        })
      );
      return;
    }
    setTeleporting(true);
    try {
      await api.post(`/services/${serviceId}/teleport`, {
        player: selectedPlayer,
        warp: warpName,
      });
      toast.success(
        t('services.warpsTeleported', {
          defaultValue: 'Teleport sent to {{player}} → {{warp}}',
          player: selectedPlayer,
          warp: warpName,
        })
      );
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setTeleporting(false);
    }
  };

  // When the user picks a different warp, update the existing iframe's hash
  // imperatively instead of remounting it. This keeps the same Bluemap webapp
  // instance alive (one polling stream, not N) while still flying the camera
  // to the new location — Bluemap reacts to hashchange natively. We do not
  // touch iframe.src because that would force a full reload and re-init.
  //
  // CAREFUL: on initial mount the iframe's contentWindow is still at
  // about:blank because the src attribute hasn't navigated yet. If we set
  // .hash on about:blank we pre-empt the src navigation entirely and the
  // iframe ends up frozen at about:blank#... — so we only run this update
  // after the iframe has reported a load event.
  useEffect(() => {
    if (!hasBluemap || !warps || warps.length === 0) return;
    if (!iframeLoaded) return;
    const w = warps[selectedIdx];
    if (!w) return;
    const iframe = iframeRef.current;
    if (!iframe || !iframe.contentWindow) return;
    try {
      // Same-origin (orchestrator → /api/...) so we can poke the inner location.
      iframe.contentWindow.location.hash = warpToBluemapHash(w);
    } catch {
      // ignore — iframe content not accessible for some reason
    }
  }, [selectedIdx, warps, hasBluemap, iframeLoaded]);

  // Pick a coordinate by clicking the Bluemap.
  //
  // When the user clicks, Bluemap renders a popup marker in the iframe
  // DOM with "Position: x: <N> z: <N>". We observe the iframe's body
  // from the parent using a standard MutationObserver — this works
  // cross-document for same-origin iframes and avoids CSP issues (no
  // inline script injection needed). The parent's MutationObserver can
  // observe any same-origin DOM node, including ones in child frames.
  //
  // The iframe body may not be ready when the effect first runs (Bluemap
  // boots async), so we poll via setInterval until it appears.
  useEffect(() => {
    if (!hasBluemap || !iframeLoaded) return;
    const iframe = iframeRef.current;
    if (!iframe) return;

    let observer: MutationObserver | null = null;
    const coordRe = /x:\s*(-?\d+)[\s\S]*z:\s*(-?\d+)/;

    const setup = (): boolean => {
      try {
        const body = iframe.contentWindow?.document?.body;
        if (!body) return false;

        observer = new MutationObserver((mutations) => {
          for (const m of mutations) {
            for (const node of m.addedNodes) {
              if (node.nodeType !== 1) continue;
              const text = (node as HTMLElement).textContent || '';
              const match = text.match(coordRe);
              if (!match) continue;
              const x = parseInt(match[1], 10);
              const z = parseInt(match[2], 10);
              if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
              let world = 'world';
              try {
                const bm = (iframe.contentWindow as any)?.bluemap;
                world = bm?.mapViewer?.map?.data?.id || 'world';
              } catch {
                // ignore
              }
              setMapCoords({ world, x, z });
            }
          }
        });

        observer.observe(body, { childList: true, subtree: true });
        return true;
      } catch {
        return false;
      }
    };

    const interval = !setup()
      ? setInterval(() => {
          if (setup()) clearInterval(interval!);
        }, 500)
      : null;

    return () => {
      if (interval) clearInterval(interval);
      observer?.disconnect();
    };
  }, [hasBluemap, iframeLoaded]);

  // Initial src for the iframe. We compute it once from the first warp so the
  // iframe never has to reload — subsequent warp clicks update the hash via
  // the effect above.
  const initialBluemapSrc =
    warps && warps[0] ? `/api/services/${serviceId}/bluemap/${warpToBluemapHash(warps[0])}` : null;

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <button
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white"
        >
          {open ? <ChevronDown className="w-5 h-5" /> : <ChevronRight className="w-5 h-5" />}
          <MapPin className="w-5 h-5" />
          {t('services.warpsTitle', { defaultValue: 'Saved locations (EssentialsX warps)' })}
          {warps && (
            <span className="ml-1 text-gray-400 text-sm font-normal">({warps.length})</span>
          )}
        </button>
        {open && (
          <button
            onClick={refresh}
            disabled={loading}
            className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800"
            title={t('common.refresh', { defaultValue: 'Refresh' })}
          >
            <RefreshCw className={`w-4 h-4 text-gray-500 ${loading ? 'animate-spin' : ''}`} />
          </button>
        )}
      </div>

      {open && (
        <>
          {warps === null ? (
            <p className="text-sm text-gray-400">{t('common.loading')}</p>
          ) : warps.length === 0 ? (
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {t('services.noWarps', {
                defaultValue:
                  'No warps saved yet. Use /setwarp <name> in-game to save your current location.',
              })}
            </p>
          ) : (
            <>
              {hasBluemap && initialBluemapSrc && (
                <iframe
                  ref={iframeRef}
                  src={initialBluemapSrc}
                  onLoad={() => setIframeLoaded(true)}
                  title="Bluemap preview"
                  className="w-full h-80 border-0 bg-black rounded-lg mb-4"
                />
              )}

              {/* Teleport-as player selector. Disabled when no one is
                  online; the warp Teleport buttons fall through to a
                  toast in that case. */}
              <div className="mb-3 flex items-center gap-2 text-sm">
                <span className="text-gray-500 dark:text-gray-400">
                  {t('services.warpsTeleportAs', { defaultValue: 'Teleport as:' })}
                </span>
                {onlinePlayers.length === 0 ? (
                  <span className="text-gray-400 italic">
                    {t('services.warpsNoOnline', { defaultValue: 'no players online' })}
                  </span>
                ) : (
                  <select
                    value={selectedPlayer}
                    onChange={(e) => setSelectedPlayer(e.target.value)}
                    className="rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2 py-1 text-gray-900 dark:text-white"
                  >
                    {onlinePlayers.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <ul className="grid gap-2 sm:grid-cols-2">
                {warps.map((w, i) => {
                  const isSelected = i === selectedIdx;
                  return (
                    <li
                      key={`${w.world}/${w.name}`}
                      className={`flex items-stretch rounded-lg overflow-hidden transition-colors ${
                        isSelected
                          ? 'bg-brand-600/20 border border-brand-500'
                          : 'bg-gray-50 dark:bg-gray-800 border border-transparent hover:bg-gray-100 dark:hover:bg-gray-700'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedIdx(i)}
                        className="flex-1 text-left p-3"
                      >
                        <div className="font-medium text-gray-900 dark:text-white">{w.name}</div>
                        <div className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                          {w.world} · {w.x.toFixed(0)} / {w.y.toFixed(0)} / {w.z.toFixed(0)}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => teleport(w.name)}
                        disabled={teleporting || !selectedPlayer}
                        title={
                          selectedPlayer
                            ? t('services.warpsTeleport', {
                                defaultValue: 'Teleport {{player}} here',
                                player: selectedPlayer,
                              })
                            : t('services.warpsNoPlayer', {
                                defaultValue: 'Pick an online player first.',
                              })
                        }
                        className="px-3 flex items-center justify-center text-brand-600 hover:bg-brand-600/10 disabled:text-gray-400 disabled:hover:bg-transparent disabled:cursor-not-allowed"
                      >
                        <Play className="w-4 h-4" />
                      </button>
                    </li>
                  );
                })}
              </ul>

              {/* Teleport to coordinates — click on the Bluemap to pick
                  a spot, or the panel shows the last clicked position.
                  MutationObserver on the iframe reads the marker popup. */}
              {hasBluemap && (
                <div className="mt-4 pt-4 border-t border-gray-200 dark:border-gray-800">
                  <div className="text-sm font-medium text-gray-900 dark:text-white mb-2">
                    {t('services.coordsTitle', { defaultValue: 'Teleport to coordinates' })}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-sm">
                    {mapCoords ? (
                      <span className="font-mono text-gray-700 dark:text-gray-300">
                        {worldToDimension(mapCoords.world)} · {mapCoords.x}, {mapCoords.z}
                      </span>
                    ) : (
                      <span className="text-gray-400 italic">
                        {t('services.coordsClickHint', {
                          defaultValue: 'Click a spot on the map to pick it',
                        })}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={teleportToCoords}
                      disabled={tpCoords || !selectedPlayer || !mapCoords}
                      className="ml-auto rounded-lg bg-brand-600 px-3 py-1 text-white hover:bg-brand-700 disabled:bg-gray-300 dark:disabled:bg-gray-700 disabled:cursor-not-allowed"
                    >
                      {tpCoords
                        ? t('common.loading')
                        : t('services.coordsAction', { defaultValue: 'Teleport here' })}
                    </button>
                  </div>
                  <p className="mt-1.5 text-xs text-gray-500 dark:text-gray-400">
                    {t('services.coordsHint', {
                      defaultValue:
                        "Click a spot on the map — the marker's position appears here. Lands on the highest solid block, never inside a wall.",
                    })}
                  </p>
                </div>
              )}
            </>
          )}
          {warps && warps.length > 0 && !hasBluemap && (
            <p className="mt-3 text-xs text-gray-500">
              {t('services.bluemapHint', {
                defaultValue:
                  'Install the Bluemap plugin from the panel above to see live map previews next to each warp.',
              })}
            </p>
          )}
        </>
      )}
    </div>
  );
}

// ---------------- Minecraft give items panel ----------------

function GameGivePanel({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [onlinePlayers, setOnlinePlayers] = useState<string[]>([]);
  const [selectedPlayer, setSelectedPlayer] = useState('');
  const [item, setItem] = useState('');
  const [count, setCount] = useState(1);
  const [giving, setGiving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const poll = async () => {
      try {
        const res = await api.get<{ players: string[] }>(`/services/${serviceId}/players`);
        setOnlinePlayers(res.players);
        if (res.players.length > 0 && !res.players.includes(selectedPlayer)) {
          setSelectedPlayer(res.players[0]);
        } else if (res.players.length === 0) {
          setSelectedPlayer('');
        }
      } catch {
        // ignore
      }
    };
    poll();
    const interval = setInterval(poll, 10_000);
    return () => clearInterval(interval);
  }, [open, serviceId]);

  const give = async () => {
    if (!selectedPlayer) {
      toast.error(t('services.giveNoPlayer', { defaultValue: 'Pick an online player first.' }));
      return;
    }
    if (!item.trim()) {
      toast.error(t('services.giveNoItem', { defaultValue: 'Enter an item ID.' }));
      return;
    }
    setGiving(true);
    try {
      await api.post(`/services/${serviceId}/give`, {
        player: selectedPlayer,
        item: item.trim(),
        count,
      });
      toast.success(
        t('services.giveSuccess', {
          defaultValue: 'Gave {{count}}x {{item}} to {{player}}',
          count,
          item,
          player: selectedPlayer,
        })
      );
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setGiving(false);
    }
  };

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white"
      >
        {open ? <ChevronDown className="w-5 h-5" /> : <ChevronRight className="w-5 h-5" />}
        <Gift className="w-5 h-5" />
        {t('services.giveTitle', { defaultValue: 'Give items' })}
      </button>

      {open && (
        <div className="mt-4 space-y-3">
          {onlinePlayers.length === 0 ? (
            <p className="text-sm text-gray-400 italic">
              {t('services.warpsNoOnline', { defaultValue: 'no players online' })}
            </p>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <span className="text-sm text-gray-500 dark:text-gray-400">
                  {t('services.warpsTeleportAs', { defaultValue: 'Player:' })}
                </span>
                <select
                  value={selectedPlayer}
                  onChange={(e) => setSelectedPlayer(e.target.value)}
                  className="rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2 py-1 text-gray-900 dark:text-white"
                >
                  {onlinePlayers.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-sm text-gray-500 dark:text-gray-400">
                  {t('services.giveItem', { defaultValue: 'Item:' })}
                </span>
                <input
                  type="text"
                  value={item}
                  onChange={(e) => setItem(e.target.value)}
                  placeholder="minecraft:diamond_sword"
                  className="flex-1 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2 py-1 text-gray-900 dark:text-white text-sm"
                />
              </div>

              <div className="flex items-center gap-2">
                <span className="text-sm text-gray-500 dark:text-gray-400">
                  {t('services.giveCount', { defaultValue: 'Count:' })}
                </span>
                <input
                  type="number"
                  min={1}
                  max={64}
                  value={count}
                  onChange={(e) =>
                    setCount(Math.min(64, Math.max(1, parseInt(e.target.value, 10) || 1)))
                  }
                  className="w-20 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2 py-1 text-gray-900 dark:text-white text-sm"
                />
              </div>

              <button
                onClick={give}
                disabled={giving || !selectedPlayer || !item.trim()}
                className="mt-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-gray-400 text-white text-sm font-medium transition-colors"
              >
                {giving ? t('common.loading') : t('services.giveButton', { defaultValue: 'Give' })}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------- Minecraft whitelist panel ----------------

interface WhitelistPlayer {
  uuid: string;
  name: string;
}

function GameWhitelistPanel({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [players, setPlayers] = useState<WhitelistPlayer[] | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [adding, setAdding] = useState(false);

  const refresh = async () => {
    setLoading(true);
    try {
      const res = await api.get<{ players: WhitelistPlayer[]; enabled: boolean }>(
        `/services/${serviceId}/whitelist`
      );
      setPlayers(res.players);
      setEnabled(res.enabled);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setLoading(false);
    }
  };

  // Lazy-load when the panel is opened.
  useEffect(() => {
    if (open && players === null) refresh();
  }, [open]);

  const toggleEnabled = async (next: boolean) => {
    try {
      await api.post(`/services/${serviceId}/whitelist/toggle`, { enabled: next });
      setEnabled(next);
      toast.success(
        next
          ? t('services.whitelistEnabled', { defaultValue: 'Whitelist enforcement enabled' })
          : t('services.whitelistDisabled', { defaultValue: 'Whitelist enforcement disabled' })
      );
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  const addPlayer = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    setAdding(true);
    try {
      await api.post(`/services/${serviceId}/whitelist`, { name });
      setNewName('');
      await refresh();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setAdding(false);
    }
  };

  const removePlayer = async (name: string) => {
    try {
      await api.delete(`/services/${serviceId}/whitelist/${encodeURIComponent(name)}`);
      await refresh();
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <button
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white"
        >
          {open ? <ChevronDown className="w-5 h-5" /> : <ChevronRight className="w-5 h-5" />}
          <UserCheck className="w-5 h-5" />
          {t('services.whitelistTitle', { defaultValue: 'Whitelist' })}
          {players && (
            <span className="ml-1 text-gray-400 text-sm font-normal">({players.length})</span>
          )}
        </button>
        {open && (
          <button
            onClick={refresh}
            disabled={loading}
            className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800"
            title={t('common.refresh', { defaultValue: 'Refresh' })}
          >
            <RefreshCw className={`w-4 h-4 text-gray-500 ${loading ? 'animate-spin' : ''}`} />
          </button>
        )}
      </div>

      {open && (
        <>
          {/* Enforcement toggle */}
          <div className="flex items-center justify-between mb-4 p-3 rounded-lg bg-gray-50 dark:bg-gray-800">
            <div>
              <div className="font-medium text-gray-900 dark:text-white">
                {t('services.whitelistEnforce', { defaultValue: 'Enforce whitelist' })}
              </div>
              <div className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                {enabled
                  ? t('services.whitelistEnforcedHint', {
                      defaultValue: 'Only listed players can join.',
                    })
                  : t('services.whitelistDisabledHint', { defaultValue: 'Anyone can join.' })}
              </div>
            </div>
            <button
              onClick={() => toggleEnabled(!enabled)}
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                enabled ? 'bg-brand-600' : 'bg-gray-300 dark:bg-gray-600'
              }`}
              role="switch"
              aria-checked={enabled}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  enabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* Add player */}
          <form onSubmit={addPlayer} className="flex gap-2 mb-4">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={t('services.whitelistAddPlaceholder', {
                defaultValue: 'Minecraft username',
              })}
              className="flex-1 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
              maxLength={32}
            />
            <button
              type="submit"
              disabled={adding || !newName.trim()}
              className="px-3 py-2 text-sm rounded-lg bg-brand-600 hover:bg-brand-700 disabled:bg-gray-400 disabled:cursor-not-allowed text-white flex items-center gap-1"
            >
              <Plus className="w-4 h-4" />
              {t('common.add', { defaultValue: 'Add' })}
            </button>
          </form>

          {/* Player list */}
          {players === null ? (
            <p className="text-sm text-gray-400">{t('common.loading')}</p>
          ) : players.length === 0 ? (
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {t('services.whitelistEmpty', { defaultValue: 'No players on the whitelist yet.' })}
            </p>
          ) : (
            <ul className="divide-y divide-gray-200 dark:divide-gray-800 rounded-lg border border-gray-200 dark:border-gray-800 overflow-hidden">
              {players.map((p) => (
                <li
                  key={p.uuid || p.name}
                  className="flex items-center justify-between px-3 py-2 bg-gray-50 dark:bg-gray-800/50"
                >
                  <div>
                    <div className="font-medium text-gray-900 dark:text-white">{p.name}</div>
                    {p.uuid && <div className="text-xs text-gray-400 font-mono">{p.uuid}</div>}
                  </div>
                  <button
                    onClick={() => removePlayer(p.name)}
                    className="p-1.5 rounded-lg hover:bg-red-100 dark:hover:bg-red-900/30 text-red-500"
                    title={t('common.remove', { defaultValue: 'Remove' })}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

export default function ServiceDetail() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [showCredentials, setShowCredentials] = useState(false);
  const [showTerminal, setShowTerminal] = useState(false);
  const [confirmDestroyOpen, setConfirmDestroyOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [credentials, setCredentials] = useState<Record<string, any> | null>(null);
  const [credentialsBackend, setCredentialsBackend] = useState<string>('local');
  const [credentialsLoading, setCredentialsLoading] = useState(false);
  const [visibleKeys, setVisibleKeys] = useState<Set<string>>(new Set());

  const { data, isLoading } = useQuery({
    queryKey: ['service', id],
    queryFn: () => api.get<{ service: any }>(`/services/${id}`),
    enabled: !!id,
    refetchInterval: 5000,
  });

  const { currentOrg, user } = useAuth();
  const canRotate =
    currentOrg?.role === 'ADMIN' || currentOrg?.role === 'OWNER' || user?.isPlatformAdmin;

  const { data: meshPolicyData } = useQuery({
    queryKey: ['service-mesh-policy', id],
    queryFn: () => api.get<{ policy: any }>(`/services/${id}/mesh-policy`),
    enabled: !!id,
  });

  const { data: orgServicesData } = useQuery({
    queryKey: ['org-services', currentOrg?.id],
    queryFn: () => api.get<{ services: any[] }>(`/services/org/${currentOrg?.id}`),
    enabled: !!currentOrg?.id,
  });

  const { data: tfStateData } = useQuery({
    queryKey: ['service-tf-state', id],
    queryFn: () => api.get<{ snapshots: any[] }>(`/services/${id}/tf-state`),
    enabled: !!id,
  });

  const { data: vulnData } = useQuery({
    queryKey: ['service-vulnerabilities', id],
    queryFn: () => api.get<{ reports: any[] }>(`/services/${id}/vulnerabilities`),
    enabled: !!id,
  });

  const { data: sloData } = useQuery({
    queryKey: ['service-slo', id],
    queryFn: () => api.get<{ slo: any; sli: any }>(`/services/${id}/slo`),
    enabled: !!id,
    refetchInterval: 30000,
  });

  const { data: driftData } = useQuery({
    queryKey: ['service-drift', id],
    queryFn: () => api.get<{ reports: any[] }>(`/services/${id}/drift`),
    enabled: !!id,
  });

  const [rotateModalOpen, setRotateModalOpen] = useState(false);
  const [rotateType, setRotateType] = useState<
    'database-root' | 'kv-secret' | 'openbao-service-token'
  >('database-root');
  const [rotateNewValue, setRotateNewValue] = useState('');

  const actionMutation = useMutation({
    mutationFn: ({ action }: { action: string }) => api.post(`/services/${id}/${action}`),
    onSuccess: (res: any) => {
      toast.success(t('services.actionStarted'));
      queryClient.invalidateQueries({ queryKey: ['service', id] });
      if (res.job?.id) setActiveJobId(res.job.id);
    },
    onError: (err) => toast.error(err.message),
  });

  const maintenanceMutation = useMutation({
    mutationFn: (enabled: boolean) => api.patch(`/services/${id}/maintenance`, { enabled }),
    onSuccess: () => {
      toast.success(t('services.maintenanceToggled'));
      queryClient.invalidateQueries({ queryKey: ['service', id] });
    },
    onError: (err) => toast.error(err.message),
  });

  const [serviceCostForm, setServiceCostForm] = useState({ monthlyCost: '0', costCurrency: 'EUR' });
  const [autoScaleForm, setAutoScaleForm] = useState({
    autoScaleEnabled: false,
    autoScaleMinReplicas: 1,
    autoScaleMaxReplicas: 3,
    autoScaleCpuThreshold: 70,
    autoScaleMemoryThreshold: 80,
  });
  const [healthCheckForm, setHealthCheckForm] = useState({
    healthCheckPath: '',
    healthCheckPort: '',
  });
  const [portForward, setPortForward] = useState<{ localPort: string; remotePort: string }>({
    localPort: '',
    remotePort: '',
  });
  const [deploymentForm, setDeploymentForm] = useState({
    deploymentMode: 'standard',
    activeColor: '',
    canaryWeight: 0,
  });
  const [meshForm, setMeshForm] = useState({
    mtlsEnabled: false,
    ingressEnabled: true,
    allowedServices: [] as string[],
  });
  const costMutation = useMutation({
    mutationFn: () =>
      api.patch(`/services/${id}/cost`, {
        monthlyCost: parseFloat(serviceCostForm.monthlyCost) || 0,
        costCurrency: serviceCostForm.costCurrency,
      }),
    onSuccess: () => {
      toast.success(t('services.costSaved'));
      queryClient.invalidateQueries({ queryKey: ['service', id] });
    },
    onError: (err) => toast.error(err.message),
  });

  const autoScaleMutation = useMutation({
    mutationFn: () => api.patch(`/services/${id}/autoscale`, autoScaleForm),
    onSuccess: () => {
      toast.success(t('services.autoScaleSaved'));
      queryClient.invalidateQueries({ queryKey: ['service', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const healthCheckMutation = useMutation({
    mutationFn: () =>
      api.patch(`/services/${id}/health-check`, {
        healthCheckPath: healthCheckForm.healthCheckPath || null,
        healthCheckPort: healthCheckForm.healthCheckPort
          ? Number(healthCheckForm.healthCheckPort)
          : null,
      }),
    onSuccess: () => {
      toast.success(t('services.healthCheckSaved'));
      queryClient.invalidateQueries({ queryKey: ['service', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const deploymentMutation = useMutation({
    mutationFn: () =>
      api.patch(`/services/${id}/deployment`, {
        deploymentMode: deploymentForm.deploymentMode,
        activeColor: deploymentForm.activeColor || null,
        canaryWeight:
          deploymentForm.deploymentMode === 'canary' ? deploymentForm.canaryWeight : null,
      }),
    onSuccess: () => {
      toast.success(t('services.deploymentSaved'));
      queryClient.invalidateQueries({ queryKey: ['service', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const switchColorMutation = useMutation({
    mutationFn: () => api.post(`/services/${id}/switch-color`),
    onSuccess: () => {
      toast.success(t('services.colorSwitched'));
      queryClient.invalidateQueries({ queryKey: ['service', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const meshPolicyMutation = useMutation({
    mutationFn: () => api.put(`/services/${id}/mesh-policy`, meshForm),
    onSuccess: () => {
      toast.success(t('services.meshPolicySaved'));
      queryClient.invalidateQueries({ queryKey: ['service-mesh-policy', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const createTfStateMutation = useMutation({
    mutationFn: () => api.post(`/services/${id}/tf-state`),
    onSuccess: () => {
      toast.success(t('services.tfStateSaved'));
      queryClient.invalidateQueries({ queryKey: ['service-tf-state', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const lockTfStateMutation = useMutation({
    mutationFn: (snapshotId: string) => api.post(`/services/${id}/tf-state/${snapshotId}/lock`),
    onSuccess: () => {
      toast.success(t('services.tfStateLocked'));
      queryClient.invalidateQueries({ queryKey: ['service-tf-state', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const unlockTfStateMutation = useMutation({
    mutationFn: (snapshotId: string) => api.post(`/services/${id}/tf-state/${snapshotId}/unlock`),
    onSuccess: () => {
      toast.success(t('services.tfStateUnlocked'));
      queryClient.invalidateQueries({ queryKey: ['service-tf-state', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const vulnerabilityScanMutation = useMutation({
    mutationFn: () => api.post(`/services/${id}/vulnerabilities`),
    onSuccess: () => {
      toast.success(t('services.vulnerabilityScanStarted'));
      queryClient.invalidateQueries({ queryKey: ['service-vulnerabilities', id] });
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const [sloForm, setSloForm] = useState({
    targetAvailability: 99.9,
    targetLatencyMs: 500,
    lookbackDays: 30,
  });
  useEffect(() => {
    if (sloData?.slo) {
      setSloForm({
        targetAvailability: sloData.slo.targetAvailability ?? 99.9,
        targetLatencyMs: sloData.slo.targetLatencyMs ?? 500,
        lookbackDays: sloData.slo.lookbackDays ?? 30,
      });
    }
  }, [sloData?.slo]);

  const sloMutation = useMutation({
    mutationFn: () => api.put(`/services/${id}/slo`, sloForm),
    onSuccess: () => {
      toast.success(t('services.sloSaved'));
      queryClient.invalidateQueries({ queryKey: ['service-slo', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const driftScanMutation = useMutation({
    mutationFn: () => api.post(`/services/${id}/drift`),
    onSuccess: () => {
      toast.success(t('services.driftScanStarted'));
      queryClient.invalidateQueries({ queryKey: ['service-drift', id] });
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const migrateMutation = useMutation({
    mutationFn: () =>
      api.post<{ jobId: string }>(`/services/${id}/migrate`, { command: 'migrate' }),
    onSuccess: () => {
      toast.success(t('services.migrationStarted'));
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const rotateMutation = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = { rotationType: rotateType };
      if (rotateType === 'kv-secret') {
        body.path = 'playit/minecraft';
        body.key = 'secret_key';
        body.newValue = rotateNewValue;
      }
      if (rotateType === 'openbao-service-token') {
        body.policyName = 'playit-minecraft-read';
        body.displayName = 'playit-minecraft';
        body.tokenFilePath = '/home/deploy/.config/openbao-token';
      }
      return api.post(`/services/${id}/rotate-credentials`, body);
    },
    onSuccess: (res: any) => {
      toast.success(t('services.rotateStarted'));
      setRotateModalOpen(false);
      setRotateNewValue('');
      queryClient.invalidateQueries({ queryKey: ['service', id] });
      if (res.job?.id) setActiveJobId(res.job.id);
    },
    onError: (err) => toast.error(err.message),
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.del(`/services/${id}`),
    onSuccess: (res: any) => {
      toast.success(t('services.destroyStarted'));
      queryClient.invalidateQueries({ queryKey: ['service', id] });
      if (res.job?.id) setActiveJobId(res.job.id);
    },
    onError: (err) => toast.error(err.message),
  });

  const fetchCredentials = async () => {
    if (credentials) {
      setShowCredentials(!showCredentials);
      return;
    }
    setCredentialsLoading(true);
    try {
      const res = await api.get<{ credentials: Record<string, any> | null; backend?: string }>(
        `/services/${id}/credentials`
      );
      setCredentials(res.credentials);
      if (res.backend) setCredentialsBackend(res.backend);
      setShowCredentials(true);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setCredentialsLoading(false);
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    toast.success(t('services.copied'));
  };

  const toggleKeyVisibility = (key: string) => {
    setVisibleKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  if (isLoading) return <CardSkeleton />;

  const service = data?.service;
  if (!service) return <p className="text-gray-500 dark:text-gray-400">{t('services.notFound')}</p>;

  useEffect(() => {
    setServiceCostForm({
      monthlyCost: String(service.monthlyCost || 0),
      costCurrency: service.costCurrency || 'EUR',
    });
    setAutoScaleForm({
      autoScaleEnabled: service.autoScaleEnabled ?? false,
      autoScaleMinReplicas: service.autoScaleMinReplicas ?? 1,
      autoScaleMaxReplicas: service.autoScaleMaxReplicas ?? 3,
      autoScaleCpuThreshold: service.autoScaleCpuThreshold ?? 70,
      autoScaleMemoryThreshold: service.autoScaleMemoryThreshold ?? 80,
    });
    setHealthCheckForm({
      healthCheckPath: service.healthCheckPath || '',
      healthCheckPort: service.healthCheckPort ? String(service.healthCheckPort) : '',
    });
    setDeploymentForm({
      deploymentMode: service.deploymentMode || 'standard',
      activeColor: service.activeColor || '',
      canaryWeight: service.canaryWeight ?? 0,
    });
    setMeshForm({
      mtlsEnabled: meshPolicyData?.policy?.mtlsEnabled ?? false,
      ingressEnabled: meshPolicyData?.policy?.ingressEnabled ?? true,
      allowedServices: meshPolicyData?.policy?.allowedServices ?? [],
    });
  }, [
    service.monthlyCost,
    service.costCurrency,
    service.autoScaleEnabled,
    service.autoScaleMinReplicas,
    service.autoScaleMaxReplicas,
    service.autoScaleCpuThreshold,
    service.autoScaleMemoryThreshold,
    service.healthCheckPath,
    service.healthCheckPort,
    service.deploymentMode,
    service.activeColor,
    service.canaryWeight,
    meshPolicyData?.policy,
  ]);

  const outputs = service.outputs as Record<string, any> | null;

  return (
    <div>
      <Link
        to="/"
        className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 mb-6"
      >
        <ArrowLeft className="w-4 h-4" />
        {t('common.back')}
      </Link>

      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">{service.name}</h1>
          <p className="text-gray-500 dark:text-gray-400">
            {service.catalogSlug} &middot; {service.ipAddress || t('services.noIp')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {service.status === 'STOPPED' && (
            <button
              onClick={() => actionMutation.mutate({ action: 'start' })}
              className="flex items-center gap-1 rounded-lg bg-green-600 px-3 py-1.5 text-sm text-white hover:bg-green-700"
            >
              <Play className="w-4 h-4" /> {t('common.start')}
            </button>
          )}
          {service.status === 'RUNNING' && (
            <>
              <button
                onClick={() => setShowTerminal(!showTerminal)}
                className="flex items-center gap-1 rounded-lg bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600"
              >
                <TerminalSquare className="w-4 h-4" /> {t('services.console')}
              </button>
              {isGameServerService(service) && (
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                  className="flex items-center gap-1 rounded-lg bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600 disabled:opacity-50"
                >
                  <Upload className="w-4 h-4" />{' '}
                  {uploading ? uploadProgress : t('services.uploadData')}
                </button>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept=".zip,.tar.gz,.tgz"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  setUploading(true);
                  setUploadProgress(t('services.uploading'));
                  try {
                    const formData = new FormData();
                    formData.append('file', file);
                    const res = await fetch(`/api/services/${id}/upload`, {
                      method: 'POST',
                      body: formData,
                      credentials: 'include',
                    });
                    if (!res.ok) {
                      const body = await res.json().catch(() => ({}));
                      throw new Error(
                        body.error?.message || body.error || t('services.uploadFailed')
                      );
                    }
                    toast.success(t('services.uploadedRestarting', { name: file.name }));
                  } catch (err: any) {
                    toast.error(err.message);
                  } finally {
                    setUploading(false);
                    setUploadProgress('');
                    e.target.value = '';
                  }
                }}
              />
              <button
                onClick={() => actionMutation.mutate({ action: 'stop' })}
                className="flex items-center gap-1 rounded-lg bg-yellow-600 px-3 py-1.5 text-sm text-white hover:bg-yellow-700"
              >
                <Square className="w-4 h-4" /> {t('common.stop')}
              </button>
              <button
                onClick={() => actionMutation.mutate({ action: 'restart' })}
                className="flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-700"
              >
                <RotateCcw className="w-4 h-4" /> {t('common.restart')}
              </button>
              {canRotate && (
                <button
                  onClick={() => setRotateModalOpen(true)}
                  className="flex items-center gap-1 rounded-lg bg-purple-600 px-3 py-1.5 text-sm text-white hover:bg-purple-700"
                >
                  <Key className="w-4 h-4" /> {t('services.rotateCredentials')}
                </button>
              )}
            </>
          )}
          {canRotate && (
            <button
              onClick={() => maintenanceMutation.mutate(!service.maintenanceMode)}
              disabled={maintenanceMutation.isPending}
              className={clsx(
                'flex items-center gap-1 rounded-lg px-3 py-1.5 text-sm text-white disabled:opacity-50',
                service.maintenanceMode
                  ? 'bg-amber-600 hover:bg-amber-700'
                  : 'bg-gray-600 hover:bg-gray-700'
              )}
              title={
                service.maintenanceMode
                  ? t('services.maintenanceOnDesc')
                  : t('services.maintenanceOffDesc')
              }
            >
              <Wrench className="w-4 h-4" />
              {service.maintenanceMode ? t('services.maintenanceOn') : t('services.maintenanceOff')}
            </button>
          )}
          {canRotate && (
            <button
              onClick={() => migrateMutation.mutate()}
              disabled={migrateMutation.isPending}
              className="flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-sm text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <Database className="w-4 h-4" />{' '}
              {t('services.migrateDatabase', { defaultValue: 'Migrate DB' })}
            </button>
          )}
          {['STOPPED', 'DEPLOYING', 'ERROR'].includes(service.status) && (
            <button
              onClick={() => setConfirmDestroyOpen(true)}
              className="flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-700"
            >
              <Trash2 className="w-4 h-4" />
              {service.catalogSlug === 'imported-vm' ? t('services.remove') : t('common.destroy')}
            </button>
          )}
          <StatusBadge status={service.status} />
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Info */}
        <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="mb-4 text-lg font-semibold text-gray-900 dark:text-white">
            {t('services.info')}
          </h2>
          <dl className="space-y-3 text-sm">
            <div className="flex justify-between">
              <dt className="text-gray-500 dark:text-gray-400">{t('services.server')}</dt>
              <dd className="text-gray-900 dark:text-white">{service.server?.name}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-gray-500 dark:text-gray-400">{t('services.vmId')}</dt>
              <dd className="text-gray-900 dark:text-white">{service.vmId ?? '-'}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-gray-500 dark:text-gray-400">{t('services.ip')}</dt>
              <dd className="text-gray-900 dark:text-white">{service.ipAddress ?? '-'}</dd>
            </div>
          </dl>
        </div>

        {/* Resources */}
        {service.vmId && <ResourceEditor serviceId={service.id} />}

        {/* Outputs */}
        {outputs && Object.keys(outputs).length > 0 && (
          <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
            <h2 className="mb-4 text-lg font-semibold text-gray-900 dark:text-white">
              {t('services.outputs')}
            </h2>
            <dl className="space-y-3 text-sm">
              {Object.entries(outputs).map(([k, v]) => (
                <div key={k} className="flex justify-between">
                  <dt className="text-gray-500 dark:text-gray-400">{k}</dt>
                  <dd className="text-gray-900 dark:text-white font-mono text-xs">
                    {typeof v === 'object' ? JSON.stringify((v as any).value ?? v) : String(v)}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </div>

      {/* Credentials */}
      {service.status === 'RUNNING' && (
        <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
              <Key className="w-5 h-5" /> {t('services.credentials')}
              {credentialsBackend === 'openbao' && (
                <span className="text-xs font-normal text-green-600 dark:text-green-400 bg-green-50 dark:bg-green-900/30 px-2 py-0.5 rounded-full">
                  OpenBao
                </span>
              )}
            </h2>
            <button
              onClick={fetchCredentials}
              disabled={credentialsLoading}
              className="flex items-center gap-1 rounded-lg bg-gray-100 dark:bg-gray-800 px-3 py-1.5 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700"
            >
              {showCredentials ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              {credentialsLoading
                ? t('common.loading')
                : showCredentials
                  ? t('services.credentialsHide')
                  : t('services.credentialsShow')}
            </button>
          </div>
          {showCredentials &&
            credentials &&
            (() => {
              // Separate _passwords (generated config secrets) from postDeploy credentials
              const passwords = credentials._passwords as Record<string, string> | undefined;
              const postDeployCreds = Object.fromEntries(
                Object.entries(credentials).filter(([k]) => k !== '_passwords')
              );

              const renderCredItem = (key: string, value: any) => (
                <div key={key} className="rounded-lg bg-gray-50 dark:bg-gray-800 p-4">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
                      {key.replace(/_/g, ' ')}
                    </span>
                    <div className="flex gap-1">
                      <button
                        onClick={() => toggleKeyVisibility(key)}
                        className="p-1 rounded hover:bg-gray-200 dark:hover:bg-gray-700"
                        title={
                          visibleKeys.has(key)
                            ? t('services.credentialsHide')
                            : t('services.credentialsReveal')
                        }
                      >
                        {visibleKeys.has(key) ? (
                          <EyeOff className="w-3.5 h-3.5 text-gray-500" />
                        ) : (
                          <Eye className="w-3.5 h-3.5 text-gray-500" />
                        )}
                      </button>
                      <button
                        onClick={() =>
                          copyToClipboard(
                            typeof value === 'object'
                              ? JSON.stringify(value, null, 2)
                              : String(value)
                          )
                        }
                        className="p-1 rounded hover:bg-gray-200 dark:hover:bg-gray-700"
                        title={t('services.copy')}
                      >
                        <Copy className="w-3.5 h-3.5 text-gray-500" />
                      </button>
                    </div>
                  </div>
                  <pre className="text-xs font-mono text-gray-600 dark:text-gray-400 whitespace-pre-wrap break-all">
                    {visibleKeys.has(key)
                      ? typeof value === 'object'
                        ? JSON.stringify(value, null, 2)
                        : String(value)
                      : '••••••••••••••••'}
                  </pre>
                </div>
              );

              return (
                <div className="space-y-4">
                  {passwords && Object.keys(passwords).length > 0 && (
                    <>
                      <h3 className="text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                        {t('services.passwords')}
                      </h3>
                      {Object.entries(passwords).map(([k, v]) => renderCredItem(k, v))}
                    </>
                  )}
                  {Object.keys(postDeployCreds).length > 0 && (
                    <>
                      {passwords && (
                        <h3 className="text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider mt-4">
                          {t('services.serviceData')}
                        </h3>
                      )}
                      {Object.entries(postDeployCreds).map(([k, v]) => renderCredItem(k, v))}
                    </>
                  )}
                </div>
              );
            })()}
          {showCredentials && !credentials && (
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {t('services.noCredentials')}
            </p>
          )}
        </div>
      )}

      {/* Terminal */}
      {showTerminal && service.status === 'RUNNING' && (
        <div
          className="mt-6 rounded-xl overflow-hidden border border-gray-200 dark:border-gray-800"
          style={{ height: '400px' }}
        >
          <Suspense
            fallback={<div className="p-4 text-gray-400">{t('services.loadingTerminal')}</div>}
          >
            <Terminal serviceId={service.id} onClose={() => setShowTerminal(false)} />
          </Suspense>
        </div>
      )}

      {/* Game-server plugin / mod manager */}
      {isGameServerService(service) && service.status === 'RUNNING' && (
        <GamePluginsPanel serviceId={service.id} />
      )}

      {/* EssentialsX warps */}
      {isGameServerService(service) && service.status === 'RUNNING' && (
        <GameWarpsPanel serviceId={service.id} />
      )}

      {/* Give items */}
      {isGameServerService(service) && service.status === 'RUNNING' && (
        <GameGivePanel serviceId={service.id} />
      )}

      {/* Minecraft whitelist */}
      {isMinecraftService(service) && service.status === 'RUNNING' && (
        <GameWhitelistPanel serviceId={service.id} />
      )}

      {/* APEX Git integration */}
      {isApexService(service) && service.status === 'RUNNING' && (
        <ApexGitPanel serviceId={service.id} />
      )}

      {/* APEX Lifecycle management */}
      {isApexService(service) && service.status === 'RUNNING' && (
        <ApexLifecyclePanel serviceId={service.id} />
      )}

      {/* APEX Workspaces */}
      {isApexService(service) && service.status === 'RUNNING' && (
        <ApexWorkspacesPanel serviceId={service.id} />
      )}

      {/* APEX Backup */}
      {isApexService(service) && service.status === 'RUNNING' && (
        <ApexBackupPanel serviceId={service.id} />
      )}

      {/* APEX Health (deep checks + EM Express) */}
      {isApexService(service) && service.status === 'RUNNING' && (
        <ApexHealthPanel serviceId={service.id} />
      )}

      {/* APEX Logs */}
      {isApexService(service) && service.status === 'RUNNING' && (
        <ApexLogsPanel serviceId={service.id} />
      )}

      {/* APEX Security (SSL / SSO / WAF) */}
      {isApexService(service) && service.status === 'RUNNING' && (
        <ApexSecurityPanel serviceId={service.id} />
      )}

      {/* Service members */}
      {canRotate && <ServiceMembersSection serviceId={service.id} orgId={service.orgId} />}

      {/* Cost tracking */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
            {t('services.cost')}
          </h2>
          <div className="flex gap-2">
            <input
              type="number"
              step="0.01"
              value={serviceCostForm.monthlyCost}
              onChange={(e) => setServiceCostForm((f) => ({ ...f, monthlyCost: e.target.value }))}
              className="flex-1 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
              placeholder={t('services.monthlyCost')}
            />
            <input
              type="text"
              value={serviceCostForm.costCurrency}
              onChange={(e) =>
                setServiceCostForm((f) => ({ ...f, costCurrency: e.target.value.toUpperCase() }))
              }
              className="w-20 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
              maxLength={3}
            />
            <button
              onClick={() => costMutation.mutate()}
              disabled={costMutation.isPending}
              className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {t('common.save')}
            </button>
          </div>
        </div>
      )}

      {/* Auto-scaling */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
            {t('services.autoScale', { defaultValue: 'Auto-scaling' })}
          </h2>
          <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 mb-4">
            <input
              type="checkbox"
              checked={autoScaleForm.autoScaleEnabled}
              onChange={(e) =>
                setAutoScaleForm((f) => ({ ...f, autoScaleEnabled: e.target.checked }))
              }
              className="rounded border-gray-300 text-brand-600 focus:ring-brand-500"
            />
            {t('services.autoScaleEnabled', { defaultValue: 'Enable auto-scaling' })}
          </label>
          <div className="grid grid-cols-2 gap-3 mb-4">
            <div>
              <label className="block text-xs text-gray-500 mb-1">
                {t('services.autoScaleMin', { defaultValue: 'Min replicas' })}
              </label>
              <input
                type="number"
                min={1}
                value={autoScaleForm.autoScaleMinReplicas}
                onChange={(e) =>
                  setAutoScaleForm((f) => ({ ...f, autoScaleMinReplicas: Number(e.target.value) }))
                }
                className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">
                {t('services.autoScaleMax', { defaultValue: 'Max replicas' })}
              </label>
              <input
                type="number"
                min={1}
                value={autoScaleForm.autoScaleMaxReplicas}
                onChange={(e) =>
                  setAutoScaleForm((f) => ({ ...f, autoScaleMaxReplicas: Number(e.target.value) }))
                }
                className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">
                {t('services.autoScaleCpu', { defaultValue: 'CPU %' })}
              </label>
              <input
                type="number"
                min={0}
                max={100}
                value={autoScaleForm.autoScaleCpuThreshold}
                onChange={(e) =>
                  setAutoScaleForm((f) => ({ ...f, autoScaleCpuThreshold: Number(e.target.value) }))
                }
                className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">
                {t('services.autoScaleMemory', { defaultValue: 'Memory %' })}
              </label>
              <input
                type="number"
                min={0}
                max={100}
                value={autoScaleForm.autoScaleMemoryThreshold}
                onChange={(e) =>
                  setAutoScaleForm((f) => ({
                    ...f,
                    autoScaleMemoryThreshold: Number(e.target.value),
                  }))
                }
                className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
              />
            </div>
          </div>
          <button
            onClick={() => autoScaleMutation.mutate()}
            disabled={autoScaleMutation.isPending}
            className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {t('common.save')}
          </button>
        </div>
      )}

      {/* Custom health check */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
            {t('services.healthCheck', { defaultValue: 'Health check endpoint' })}
          </h2>
          <div className="flex gap-2">
            <input
              type="text"
              value={healthCheckForm.healthCheckPath}
              onChange={(e) =>
                setHealthCheckForm((f) => ({ ...f, healthCheckPath: e.target.value }))
              }
              placeholder="/health"
              className="flex-1 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
            />
            <input
              type="number"
              value={healthCheckForm.healthCheckPort}
              onChange={(e) =>
                setHealthCheckForm((f) => ({ ...f, healthCheckPort: e.target.value }))
              }
              placeholder="Port"
              className="w-24 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
            />
            <button
              onClick={() => healthCheckMutation.mutate()}
              disabled={healthCheckMutation.isPending}
              className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {t('common.save')}
            </button>
          </div>
        </div>
      )}

      {/* Port forward helper */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
            {t('services.portForward', { defaultValue: 'Port forward' })}
          </h2>
          <div className="flex gap-2 mb-3">
            <input
              type="number"
              value={portForward.localPort}
              onChange={(e) => setPortForward((p) => ({ ...p, localPort: e.target.value }))}
              placeholder={t('services.localPort', { defaultValue: 'Local port' })}
              className="flex-1 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
            />
            <input
              type="number"
              value={portForward.remotePort}
              onChange={(e) => setPortForward((p) => ({ ...p, remotePort: e.target.value }))}
              placeholder={t('services.remotePort', { defaultValue: 'Remote port' })}
              className="flex-1 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
            />
          </div>
          {portForward.localPort && portForward.remotePort && (
            <code className="block rounded bg-gray-100 dark:bg-gray-800 px-3 py-2 text-xs text-gray-900 dark:text-white">
              ssh -L {portForward.localPort}:localhost:{portForward.remotePort}{' '}
              {service.server?.sshUser || 'root'}@{service.ipAddress}
            </code>
          )}
        </div>
      )}

      {/* Deployment mode */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
            {t('services.deployment', { defaultValue: 'Deployment strategy' })}
          </h2>
          <div className="flex gap-2 mb-3">
            <select
              value={deploymentForm.deploymentMode}
              onChange={(e) => setDeploymentForm((f) => ({ ...f, deploymentMode: e.target.value }))}
              className="flex-1 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
            >
              <option value="standard">Standard</option>
              <option value="blue-green">Blue/Green</option>
              <option value="canary">Canary</option>
            </select>
            {deploymentForm.deploymentMode === 'blue-green' && (
              <select
                value={deploymentForm.activeColor}
                onChange={(e) => setDeploymentForm((f) => ({ ...f, activeColor: e.target.value }))}
                className="w-28 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
              >
                <option value="">Color</option>
                <option value="blue">Blue</option>
                <option value="green">Green</option>
              </select>
            )}
            {deploymentForm.deploymentMode === 'canary' && (
              <input
                type="number"
                min={0}
                max={100}
                value={deploymentForm.canaryWeight}
                onChange={(e) =>
                  setDeploymentForm((f) => ({ ...f, canaryWeight: Number(e.target.value) }))
                }
                placeholder="Weight %"
                className="w-24 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
              />
            )}
            <button
              onClick={() => deploymentMutation.mutate()}
              disabled={deploymentMutation.isPending}
              className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {t('common.save')}
            </button>
          </div>
          {service.deploymentMode === 'blue-green' && (
            <button
              onClick={() => switchColorMutation.mutate()}
              disabled={switchColorMutation.isPending}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {t('services.switchColor', { defaultValue: 'Switch color' })} (
              {service.activeColor || 'none'} active)
            </button>
          )}
        </div>
      )}

      {/* Service mesh / mTLS policy */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
            {t('services.meshPolicy', { defaultValue: 'Service mesh policy' })}
          </h2>
          <div className="space-y-3 mb-4">
            <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
              <input
                type="checkbox"
                checked={meshForm.mtlsEnabled}
                onChange={(e) => setMeshForm((f) => ({ ...f, mtlsEnabled: e.target.checked }))}
                className="rounded border-gray-300 text-brand-600 focus:ring-brand-500"
              />
              {t('services.mtlsEnabled', { defaultValue: 'Require mTLS' })}
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
              <input
                type="checkbox"
                checked={meshForm.ingressEnabled}
                onChange={(e) => setMeshForm((f) => ({ ...f, ingressEnabled: e.target.checked }))}
                className="rounded border-gray-300 text-brand-600 focus:ring-brand-500"
              />
              {t('services.ingressEnabled', { defaultValue: 'Allow ingress' })}
            </label>
            <div>
              <label className="block text-sm text-gray-500 dark:text-gray-400 mb-1">
                {t('services.allowedServices', { defaultValue: 'Allowed caller services' })}
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(orgServicesData?.services || [])
                  .filter((s: any) => s.id !== id)
                  .map((s: any) => (
                    <label
                      key={s.id}
                      className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300"
                    >
                      <input
                        type="checkbox"
                        checked={meshForm.allowedServices.includes(s.id)}
                        onChange={(e) =>
                          setMeshForm((f) => ({
                            ...f,
                            allowedServices: e.target.checked
                              ? [...f.allowedServices, s.id]
                              : f.allowedServices.filter((x) => x !== s.id),
                          }))
                        }
                        className="rounded border-gray-300 text-brand-600 focus:ring-brand-500"
                      />
                      {s.name}
                    </label>
                  ))}
              </div>
            </div>
          </div>
          <button
            onClick={() => meshPolicyMutation.mutate()}
            disabled={meshPolicyMutation.isPending}
            className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {t('common.save')}
          </button>
        </div>
      )}

      {/* Terraform state snapshots */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              {t('services.tfStateSnapshots', { defaultValue: 'Terraform state snapshots' })}
            </h2>
            <button
              onClick={() => createTfStateMutation.mutate()}
              disabled={createTfStateMutation.isPending}
              className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {t('services.saveTfState', { defaultValue: 'Snapshot state' })}
            </button>
          </div>
          <div className="space-y-2">
            {tfStateData?.snapshots && tfStateData.snapshots.length > 0 ? (
              tfStateData.snapshots.map((s: any) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-gray-800"
                >
                  <div>
                    <span className="text-sm font-medium text-gray-900 dark:text-white">
                      {new Date(s.createdAt).toLocaleString()}
                    </span>
                    {s.locked && <span className="ml-2 text-xs text-amber-600">locked</span>}
                  </div>
                  <div className="flex gap-2">
                    {s.locked ? (
                      <button
                        onClick={() => unlockTfStateMutation.mutate(s.id)}
                        disabled={unlockTfStateMutation.isPending}
                        className="text-xs text-brand-600 hover:text-brand-500 disabled:opacity-50"
                      >
                        {t('services.unlockTfState', { defaultValue: 'Unlock' })}
                      </button>
                    ) : (
                      <button
                        onClick={() => lockTfStateMutation.mutate(s.id)}
                        disabled={lockTfStateMutation.isPending}
                        className="text-xs text-brand-600 hover:text-brand-500 disabled:opacity-50"
                      >
                        {t('services.lockTfState', { defaultValue: 'Lock' })}
                      </button>
                    )}
                  </div>
                </div>
              ))
            ) : (
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {t('services.noTfStateSnapshots', { defaultValue: 'No state snapshots' })}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Vulnerability reports */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              {t('services.vulnerabilityReports', { defaultValue: 'Vulnerability reports' })}
            </h2>
            <button
              onClick={() => vulnerabilityScanMutation.mutate()}
              disabled={vulnerabilityScanMutation.isPending}
              className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {t('services.scanVulnerabilities', { defaultValue: 'Scan now' })}
            </button>
          </div>
          <div className="space-y-2">
            {vulnData?.reports && vulnData.reports.length > 0 ? (
              vulnData.reports.map((r: any) => (
                <div key={r.id} className="p-3 rounded-lg bg-gray-50 dark:bg-gray-800">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-sm font-medium text-gray-900 dark:text-white">
                      {new Date(r.createdAt).toLocaleString()}
                    </span>
                    <span className="text-xs text-gray-500">{r.scanner}</span>
                  </div>
                  <div className="flex gap-2 text-xs">
                    {r.critical > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-700">
                        {r.critical} critical
                      </span>
                    )}
                    {r.high > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-orange-100 text-orange-700">
                        {r.high} high
                      </span>
                    )}
                    {r.medium > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-yellow-100 text-yellow-700">
                        {r.medium} medium
                      </span>
                    )}
                    {r.low > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-700">
                        {r.low} low
                      </span>
                    )}
                    {r.critical + r.high + r.medium + r.low === 0 && (
                      <span className="text-green-600">No findings</span>
                    )}
                  </div>
                </div>
              ))
            ) : (
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {t('services.noVulnerabilityReports', { defaultValue: 'No vulnerability reports' })}
              </p>
            )}
          </div>
        </div>
      )}

      {/* SLO / SLI */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
            {t('services.slo', { defaultValue: 'SLO / SLI' })}
          </h2>
          {sloData?.sli && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
              <div className="rounded-lg bg-gray-50 dark:bg-gray-800 p-3">
                <div className="text-xs text-gray-500">
                  {t('services.availability', { defaultValue: 'Availability' })}
                </div>
                <div
                  className={clsx(
                    'text-lg font-semibold',
                    sloData.sli.availability >= (sloData.slo?.targetAvailability || 99.9)
                      ? 'text-green-600'
                      : 'text-red-600'
                  )}
                >
                  {sloData.sli.availability}%
                </div>
              </div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-800 p-3">
                <div className="text-xs text-gray-500">
                  {t('services.avgLatency', { defaultValue: 'Avg latency' })}
                </div>
                <div className="text-lg font-semibold text-gray-900 dark:text-white">
                  {sloData.sli.avgLatency}ms
                </div>
              </div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-800 p-3">
                <div className="text-xs text-gray-500">
                  {t('services.p95Latency', { defaultValue: 'P95 latency' })}
                </div>
                <div className="text-lg font-semibold text-gray-900 dark:text-white">
                  {sloData.sli.p95Latency}ms
                </div>
              </div>
              <div className="rounded-lg bg-gray-50 dark:bg-gray-800 p-3">
                <div className="text-xs text-gray-500">
                  {t('services.checks', { defaultValue: 'Checks' })}
                </div>
                <div className="text-lg font-semibold text-gray-900 dark:text-white">
                  {sloData.sli.up}/{sloData.sli.totalChecks}
                </div>
              </div>
            </div>
          )}
          <div className="grid grid-cols-3 gap-2 mb-3">
            <div>
              <label className="block text-xs text-gray-500 mb-1">
                {t('services.targetAvailability', { defaultValue: 'Target avail. %' })}
              </label>
              <input
                type="number"
                step="0.1"
                value={sloForm.targetAvailability}
                onChange={(e) =>
                  setSloForm((f) => ({ ...f, targetAvailability: Number(e.target.value) }))
                }
                className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">
                {t('services.targetLatency', { defaultValue: 'Target latency ms' })}
              </label>
              <input
                type="number"
                value={sloForm.targetLatencyMs}
                onChange={(e) =>
                  setSloForm((f) => ({ ...f, targetLatencyMs: Number(e.target.value) }))
                }
                className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">
                {t('services.lookbackDays', { defaultValue: 'Lookback days' })}
              </label>
              <input
                type="number"
                value={sloForm.lookbackDays}
                onChange={(e) =>
                  setSloForm((f) => ({ ...f, lookbackDays: Number(e.target.value) }))
                }
                className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
              />
            </div>
          </div>
          <button
            onClick={() => sloMutation.mutate()}
            disabled={sloMutation.isPending}
            className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {t('common.save')}
          </button>
        </div>
      )}

      {/* Configuration drift */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              {t('services.drift', { defaultValue: 'Config drift' })}
            </h2>
            <button
              onClick={() => driftScanMutation.mutate()}
              disabled={driftScanMutation.isPending}
              className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {t('services.scanDrift', { defaultValue: 'Scan drift' })}
            </button>
          </div>
          <div className="space-y-2">
            {driftData?.reports && driftData.reports.length > 0 ? (
              driftData.reports.map((r: any) => (
                <div key={r.id} className="p-3 rounded-lg bg-gray-50 dark:bg-gray-800">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-sm font-medium text-gray-900 dark:text-white">
                      {new Date(r.createdAt).toLocaleString()}
                    </span>
                    {r.driftDetected ? (
                      <span className="text-xs font-medium px-1.5 py-0.5 rounded bg-red-100 text-red-700">
                        {t('services.driftDetected', { defaultValue: 'Drift detected' })}
                      </span>
                    ) : (
                      <span className="text-xs font-medium px-1.5 py-0.5 rounded bg-green-100 text-green-700">
                        {t('services.noDrift', { defaultValue: 'No drift' })}
                      </span>
                    )}
                  </div>
                  {r.driftDetected && r.diffs && (
                    <div className="text-xs text-gray-600 dark:text-gray-400">
                      {(r.diffs as any[]).length}{' '}
                      {t('services.diffs', { defaultValue: 'differences' })}
                    </div>
                  )}
                </div>
              ))
            ) : (
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {t('services.noDriftReports', { defaultValue: 'No drift reports' })}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Git app panel (deploy status, redeploy, rollback) */}
      {isAppService(service) && service.status === 'RUNNING' && <AppPanel service={service} />}

      {/* Generic service logs (docker/journald on the service VM) — APEX has its own aggregated panel */}
      {!isApexService(service) && service.status === 'RUNNING' && (
        <ServiceLogsPanel serviceId={service.id} />
      )}

      {/* Per-container resource usage (docker stats) — hidden when no containers */}
      {!isApexService(service) && service.status === 'RUNNING' && (
        <ServiceMetricsPanel serviceId={service.id} />
      )}

      {/* Scheduled tasks (cron-driven SSH commands on the service VM) */}
      {service.status === 'RUNNING' && <ServiceTasksPanel serviceId={service.id} />}

      {/* Recent jobs */}
      {service.jobs?.length > 0 && (
        <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="mb-4 text-lg font-semibold text-gray-900 dark:text-white">
            {t('services.recentJobs')}
          </h2>
          <div className="space-y-2">
            {service.jobs.map((job: any) => (
              <button
                key={job.id}
                onClick={() => setActiveJobId(activeJobId === job.id ? null : job.id)}
                className="w-full flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors text-left"
              >
                <span className="text-sm text-gray-700 dark:text-gray-300">
                  {t('jobTypes.' + job.type, { defaultValue: job.type.replace(/_/g, ' ') })}
                </span>
                <StatusBadge status={job.status} />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Dependencies */}
      {canRotate && <TagsSection serviceId={service.id} />}

      {canRotate && <VersionsSection serviceId={service.id} />}
      {canRotate && <BuildsSection serviceId={service.id} />}
      {canRotate && <CredentialVersionsSection serviceId={service.id} />}

      {canRotate && <DependenciesSection serviceId={service.id} orgId={service.orgId} />}

      {/* Live logs */}
      {activeJobId && (
        <div className="mt-6">
          <JobLogs jobId={activeJobId} />
        </div>
      )}

      {/* Destroy confirmation modal with password verification */}
      <ConfirmModal
        open={confirmDestroyOpen}
        onClose={() => setConfirmDestroyOpen(false)}
        onConfirm={() => {}}
        onConfirmWithPassword={() => {
          setConfirmDestroyOpen(false);
          deleteMutation.mutate();
        }}
        title={service.catalogSlug === 'imported-vm' ? t('services.remove') : t('common.destroy')}
        message={
          service.catalogSlug === 'imported-vm'
            ? t('services.removeImportedConfirm', {
                defaultValue:
                  'This will only remove the service record from the Orchestrator. The underlying VM will NOT be deleted from Proxmox.',
              })
            : t('services.destroyConfirm', {
                defaultValue:
                  'This will permanently destroy the service and its VM. This action cannot be undone.',
              })
        }
        confirmLabel={
          service.catalogSlug === 'imported-vm' ? t('services.remove') : t('common.destroy')
        }
        requirePassword
        loading={deleteMutation.isPending}
      />

      {rotateModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
          onClick={() => setRotateModalOpen(false)}
        >
          <div
            className="mx-4 w-full max-w-md rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
              {t('services.rotateCredentials')}
            </h3>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  {t('services.rotateType', { defaultValue: 'Rotation type' })}
                </label>
                <select
                  value={rotateType}
                  onChange={(e) => setRotateType(e.target.value as typeof rotateType)}
                  className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                >
                  <option value="database-root">
                    {t('services.rotateDatabaseRoot', { defaultValue: 'Database root password' })}
                  </option>
                  <option value="kv-secret">
                    {t('services.rotatePlayitSecret', { defaultValue: 'playit.gg secret' })}
                  </option>
                  <option value="openbao-service-token">
                    {t('services.rotateOpenBaoToken', { defaultValue: 'OpenBao service token' })}
                  </option>
                </select>
              </div>
              {rotateType === 'kv-secret' && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    {t('services.rotateNewValue', { defaultValue: 'New secret value' })}
                  </label>
                  <input
                    type="text"
                    value={rotateNewValue}
                    onChange={(e) => setRotateNewValue(e.target.value)}
                    placeholder={t('services.rotateNewValuePlaceholder', {
                      defaultValue: 'Paste the new playit secret key',
                    })}
                    className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                  />
                </div>
              )}
            </div>
            <div className="flex justify-end gap-3 mt-6">
              <button
                onClick={() => setRotateModalOpen(false)}
                className="rounded-lg px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={() => rotateMutation.mutate()}
                disabled={
                  rotateMutation.isPending || (rotateType === 'kv-secret' && !rotateNewValue)
                }
                className="rounded-lg px-4 py-2 text-sm font-medium text-white bg-purple-600 hover:bg-purple-700 disabled:opacity-50 transition-colors"
              >
                {rotateMutation.isPending ? t('common.loading') : t('services.rotateCredentials')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function TagsSection({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [input, setInput] = useState('');

  const { data } = useQuery({
    queryKey: ['service', serviceId],
    queryFn: () => api.get<{ service: any }>(`/services/${serviceId}`),
  });

  const saveMutation = useMutation({
    mutationFn: (tags: string[]) => api.patch(`/services/${serviceId}/tags`, { tags }),
    onSuccess: () => {
      toast.success(t('services.tagsSaved'));
      queryClient.invalidateQueries({ queryKey: ['service', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const tags: string[] = data?.service?.tags || [];

  const addTag = () => {
    const tag = input.trim().toLowerCase();
    if (!tag || tags.includes(tag)) return;
    saveMutation.mutate([...tags, tag]);
    setInput('');
  };

  const removeTag = (tag: string) => {
    saveMutation.mutate(tags.filter((t) => t !== tag));
  };

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
        {t('services.tags')}
      </h2>
      <div className="flex flex-wrap gap-2 mb-3">
        {tags.map((tag) => (
          <span
            key={tag}
            className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded-full bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300"
          >
            {tag}
            <button onClick={() => removeTag(tag)} className="text-gray-400 hover:text-red-500">
              ×
            </button>
          </span>
        ))}
        {tags.length === 0 && (
          <p className="text-sm text-gray-500 dark:text-gray-400">{t('services.noTags')}</p>
        )}
      </div>
      <div className="flex gap-2">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && addTag()}
          placeholder={t('services.tagPlaceholder')}
          className="flex-1 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
        />
        <button
          onClick={addTag}
          disabled={!input.trim() || saveMutation.isPending}
          className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
        >
          {t('common.add')}
        </button>
      </div>
    </div>
  );
}

function VersionsSection({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ['service-versions', serviceId],
    queryFn: () => api.get<{ versions: any[] }>(`/services/${serviceId}/versions`),
  });

  const snapshotMutation = useMutation({
    mutationFn: () => api.post(`/services/${serviceId}/versions`),
    onSuccess: () => {
      toast.success(t('serviceDetail.versionSaved'));
      queryClient.invalidateQueries({ queryKey: ['service-versions', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const rollbackMutation = useMutation({
    mutationFn: (versionId: string) =>
      api.post<{ jobId: string }>(`/services/${serviceId}/rollback/${versionId}`),
    onSuccess: () => {
      toast.success(t('serviceDetail.rollbackStarted'));
      queryClient.invalidateQueries({ queryKey: ['service', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const versions = data?.versions || [];

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
          {t('serviceDetail.versions')}
        </h2>
        <button
          onClick={() => snapshotMutation.mutate()}
          disabled={snapshotMutation.isPending}
          className="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-50"
        >
          {snapshotMutation.isPending ? t('common.loading') : t('serviceDetail.saveVersion')}
        </button>
      </div>
      {isLoading ? (
        <p className="text-sm text-gray-500">{t('common.loading')}</p>
      ) : versions.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">{t('serviceDetail.noVersions')}</p>
      ) : (
        <ul className="space-y-2">
          {versions.map((v: any) => (
            <li
              key={v.id}
              className="flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-gray-800"
            >
              <div>
                <p className="text-sm font-medium text-gray-900 dark:text-white">
                  {new Date(v.createdAt).toLocaleString()}
                </p>
                <p className="text-xs text-gray-500">{Object.keys(v.config || {}).length} keys</p>
              </div>
              <button
                onClick={() => rollbackMutation.mutate(v.id)}
                disabled={rollbackMutation.isPending}
                className="text-xs text-brand-600 hover:text-brand-500 disabled:opacity-50"
              >
                {t('serviceDetail.rollback')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DependenciesSection({ serviceId, orgId }: { serviceId: string; orgId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<string[]>([]);

  const { data: service } = useQuery({
    queryKey: ['service', serviceId],
    queryFn: () => api.get<{ service: any }>(`/services/${serviceId}`),
  });

  const { data: servicesData } = useQuery({
    queryKey: ['services', orgId],
    queryFn: () => api.get<{ services: any[] }>(`/services/org/${orgId}`),
    enabled: !!orgId,
  });

  useState(() => {
    if (service?.service?.dependsOn) setSelected(service.service.dependsOn);
  });

  const saveMutation = useMutation({
    mutationFn: (dependsOn: string[]) =>
      api.patch(`/services/${serviceId}/dependencies`, { dependsOn }),
    onSuccess: () => {
      toast.success(t('services.dependenciesSaved', { defaultValue: 'Dependencies saved' }));
      queryClient.invalidateQueries({ queryKey: ['service', serviceId] });
      queryClient.invalidateQueries({ queryKey: ['services-graph', orgId] });
    },
    onError: (err) => toast.error(err.message),
  });

  const available = (servicesData?.services || []).filter((s: any) => s.id !== serviceId);

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
        {t('services.dependencies')}
      </h2>
      {available.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {t('services.noDependenciesAvailable', { defaultValue: 'No other services available' })}
        </p>
      ) : (
        <div className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-2">
            {available.map((s: any) => (
              <label
                key={s.id}
                className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300"
              >
                <input
                  type="checkbox"
                  checked={selected.includes(s.id)}
                  onChange={(e) => {
                    setSelected((prev) =>
                      e.target.checked ? [...prev, s.id] : prev.filter((id) => id !== s.id)
                    );
                  }}
                  className="rounded border-gray-300 text-brand-600 focus:ring-brand-500"
                />
                {s.name}
              </label>
            ))}
          </div>
          <button
            onClick={() => saveMutation.mutate(selected)}
            disabled={saveMutation.isPending}
            className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {saveMutation.isPending ? t('common.saving') : t('common.save')}
          </button>
        </div>
      )}
    </div>
  );
}

function ServiceMembersSection({ serviceId, orgId }: { serviceId: string; orgId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [userId, setUserId] = useState('');
  const [role, setRole] = useState<'VIEWER' | 'MEMBER' | 'ADMIN'>('VIEWER');

  const { data: membersData } = useQuery({
    queryKey: ['service-members', serviceId],
    queryFn: () => api.get<{ members: any[] }>(`/services/${serviceId}/members`),
  });

  const { data: orgMembersData } = useQuery({
    queryKey: ['org-members', orgId],
    queryFn: () => api.get<{ members: any[] }>(`/orgs/${orgId}/members`),
    enabled: !!orgId,
  });

  const addMutation = useMutation({
    mutationFn: () => api.put(`/services/${serviceId}/members`, { userId, role }),
    onSuccess: () => {
      toast.success(t('services.memberAdded'));
      setUserId('');
      queryClient.invalidateQueries({ queryKey: ['service-members', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const removeMutation = useMutation({
    mutationFn: (uid: string) => api.delete(`/services/${serviceId}/members/${uid}`),
    onSuccess: () => {
      toast.success(t('services.memberRemoved'));
      queryClient.invalidateQueries({ queryKey: ['service-members', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const members = membersData?.members || [];
  const orgMembers = orgMembersData?.members || [];
  const eligibleUsers = orgMembers.filter(
    (m: any) => !members.some((sm: any) => sm.userId === m.user.id)
  );

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
        {t('services.members')}
      </h2>
      {members.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">{t('services.noMembers')}</p>
      ) : (
        <ul className="space-y-2 mb-4">
          {members.map((m: any) => (
            <li
              key={m.id}
              className="flex items-center justify-between rounded-lg bg-gray-50 dark:bg-gray-800 p-3"
            >
              <div>
                <p className="text-sm font-medium text-gray-900 dark:text-white">
                  {m.user.name || m.user.email}
                </p>
                <p className="text-xs text-gray-500">{m.user.email}</p>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-brand-100 dark:bg-brand-900/30 text-brand-700 dark:text-brand-300">
                  {m.role}
                </span>
                <button
                  onClick={() => removeMutation.mutate(m.userId)}
                  disabled={removeMutation.isPending}
                  className="text-gray-400 hover:text-red-500 disabled:opacity-50"
                >
                  {t('common.delete')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {eligibleUsers.length > 0 && (
        <div className="flex gap-2">
          <select
            value={userId}
            onChange={(e) => setUserId(e.target.value)}
            className="flex-1 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
          >
            <option value="">{t('services.selectUser')}</option>
            {eligibleUsers.map((m: any) => (
              <option key={m.user.id} value={m.user.id}>
                {m.user.name || m.user.email}
              </option>
            ))}
          </select>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as any)}
            className="w-28 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
          >
            <option value="VIEWER">VIEWER</option>
            <option value="MEMBER">MEMBER</option>
            <option value="ADMIN">ADMIN</option>
          </select>
          <button
            onClick={() => addMutation.mutate()}
            disabled={!userId || addMutation.isPending}
            className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {t('common.add')}
          </button>
        </div>
      )}
    </div>
  );
}

function BuildsSection({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const { data, isLoading } = useQuery({
    queryKey: ['service-builds', serviceId],
    queryFn: () => api.get<{ builds: any[] }>(`/services/${serviceId}/builds`),
    refetchInterval: 10000,
  });

  const builds = data?.builds || [];

  const statusClass = (status: string) => {
    switch (status) {
      case 'SUCCESS':
        return 'bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-300';
      case 'FAILURE':
        return 'bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300';
      case 'RUNNING':
        return 'bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300';
      default:
        return 'bg-gray-50 dark:bg-gray-800 text-gray-600 dark:text-gray-400';
    }
  };

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
        {t('serviceDetail.builds', { defaultValue: 'Builds' })}
      </h2>
      {isLoading ? (
        <div className="space-y-2">
          <CardSkeleton />
          <CardSkeleton />
          <CardSkeleton />
        </div>
      ) : builds.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {t('serviceDetail.noBuilds', { defaultValue: 'No build statuses yet' })}
        </p>
      ) : (
        <div className="space-y-2">
          {builds.map((b: any) => (
            <div
              key={b.id}
              className="flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-gray-800"
            >
              <div>
                <span className="text-sm font-mono text-gray-900 dark:text-white">
                  {b.commitSha.slice(0, 7)}
                </span>
                {b.branch && <span className="ml-2 text-xs text-gray-500">{b.branch}</span>}
                {b.logUrl && (
                  <a
                    href={b.logUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-2 text-xs text-brand-600 hover:underline"
                  >
                    {t('serviceDetail.buildLogs', { defaultValue: 'Logs' })}
                  </a>
                )}
              </div>
              <span
                className={clsx(
                  'text-xs font-medium px-2 py-0.5 rounded-full',
                  statusClass(b.status)
                )}
              >
                {b.status}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function CredentialVersionsSection({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ['service-credential-versions', serviceId],
    queryFn: () => api.get<{ versions: any[] }>(`/services/${serviceId}/credentials/versions`),
  });

  const saveMutation = useMutation({
    mutationFn: () => api.post(`/services/${serviceId}/credentials/versions`),
    onSuccess: () => {
      toast.success(
        t('serviceDetail.credentialVersionSaved', { defaultValue: 'Credential snapshot saved' })
      );
      queryClient.invalidateQueries({ queryKey: ['service-credential-versions', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const restoreMutation = useMutation({
    mutationFn: (versionId: string) =>
      api.post(`/services/${serviceId}/credentials/versions/${versionId}/restore`),
    onSuccess: () => {
      toast.success(
        t('serviceDetail.credentialVersionRestored', {
          defaultValue: 'Credential version restored',
        })
      );
      queryClient.invalidateQueries({ queryKey: ['service', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const versions = data?.versions || [];

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
          {t('serviceDetail.credentialVersions', { defaultValue: 'Credential versions' })}
        </h2>
        <button
          onClick={() => saveMutation.mutate()}
          disabled={saveMutation.isPending}
          className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
        >
          {t('serviceDetail.saveCredentialVersion', { defaultValue: 'Save current' })}
        </button>
      </div>
      {isLoading ? (
        <div className="space-y-2">
          <CardSkeleton />
          <CardSkeleton />
        </div>
      ) : versions.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {t('serviceDetail.noCredentialVersions', {
            defaultValue: 'No saved credential versions',
          })}
        </p>
      ) : (
        <div className="space-y-2">
          {versions.map((v: any) => (
            <div
              key={v.id}
              className="flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-gray-800"
            >
              <span className="text-sm text-gray-700 dark:text-gray-300">
                {new Date(v.createdAt).toLocaleString()}
              </span>
              <button
                onClick={() => restoreMutation.mutate(v.id)}
                disabled={restoreMutation.isPending}
                className="text-xs text-brand-600 hover:text-brand-500 disabled:opacity-50"
              >
                {t('serviceDetail.restoreCredentialVersion', { defaultValue: 'Restore' })}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
