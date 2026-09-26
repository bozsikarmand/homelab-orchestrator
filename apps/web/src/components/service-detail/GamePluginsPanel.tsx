import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Puzzle, RefreshCw, Trash2, ChevronDown, ChevronRight, Search, X } from 'lucide-react';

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

export function GamePluginsPanel({ serviceId }: { serviceId: string }) {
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
    <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-zinc-900 dark:text-white">
          <Puzzle className="w-5 h-5" />{' '}
          {t('services.pluginsTitle', { defaultValue: 'Plugins / Mods' })}
        </h2>
        <button
          onClick={refresh}
          disabled={loadingList}
          className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
          title={t('common.refresh', { defaultValue: 'Refresh' })}
        >
          <RefreshCw className={`w-4 h-4 text-zinc-500 ${loadingList ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Installed list */}
      <div className="mb-6">
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
            {t('services.installedPlugins', { defaultValue: 'Installed' })}
            {installed && <span className="ml-1 text-zinc-400">({installed.length})</span>}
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
          <p className="text-sm text-zinc-400">{t('common.loading')}</p>
        ) : installed.length === 0 ? (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            {t('services.noPlugins', { defaultValue: 'No plugins installed yet.' })}
          </p>
        ) : (
          <ul className="space-y-1.5">
            {installed.map((p) => (
              <li
                key={p.filename}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-800"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-zinc-900 dark:text-white truncate">{p.filename}</div>
                  <div className="text-xs text-zinc-500">{(p.sizeBytes / 1024).toFixed(0)} KB</div>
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
          className="flex items-center gap-1 text-sm font-medium text-zinc-700 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white mb-2"
        >
          {searchOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
          {t('services.installNew', { defaultValue: 'Browse & install' })}
        </button>
        {searchOpen && (
          <>
            <div className="relative mb-3">
              <Search className="absolute left-3 top-2.5 w-4 h-4 text-zinc-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('services.pluginSearchPlaceholder', {
                  defaultValue: 'Search Spiget + Modrinth (name or ID)…',
                })}
                className="w-full pl-9 pr-3 py-2 text-sm border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white"
              />
              {query && (
                <button
                  onClick={() => setQuery('')}
                  className="absolute right-2 top-2.5 text-zinc-400 hover:text-zinc-600"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            {!query.trim() && (
              <p className="text-xs text-zinc-500 mb-2">
                {popularLoading
                  ? t('common.loading')
                  : t('services.popularPlugins', {
                      defaultValue: 'Most popular — start typing to search the full catalog',
                    })}
              </p>
            )}
            {searching && (
              <p className="text-xs text-zinc-500">
                {t('common.searching', { defaultValue: 'Searching…' })}
              </p>
            )}
            {!searching && query.trim() && displayed.length === 0 && (
              <p className="text-xs text-zinc-500">
                {t('common.noResults', { defaultValue: 'No results' })}
              </p>
            )}
            <ul className="space-y-1.5 max-h-80 overflow-y-auto">
              {displayed.map((r) => {
                const key = `${r.source}:${r.value}`;
                return (
                  <li
                    key={key}
                    className="flex items-start justify-between gap-2 px-3 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-800"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-[9px] uppercase font-semibold rounded px-1 py-0.5 ${r.source === 'spiget' ? 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300' : 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300'}`}
                        >
                          {r.source}
                        </span>
                        <span className="text-sm text-zinc-900 dark:text-white font-medium">
                          {r.label}
                        </span>
                      </div>
                      {r.sub && (
                        <div className="text-xs text-zinc-500 line-clamp-2 mt-0.5">{r.sub}</div>
                      )}
                    </div>
                    <button
                      onClick={() => install(r)}
                      disabled={installingId !== null}
                      className="shrink-0 px-3 py-1 text-xs rounded-lg bg-accent-600 text-white hover:bg-accent-700 disabled:opacity-50"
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
