import { useState, useEffect, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { CardSkeleton } from '../components/Skeleton';
import clsx from 'clsx';
import {
  Search,
  Database,
  X,
  Cpu,
  MemoryStick,
  HardDrive,
  ChevronDown,
  Rocket,
  Gamepad2,
  Container,
  Activity,
  Server,
  Shield,
  Globe,
  BookOpen,
  Lock,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

type RemoteOption = { value: string; label: string; sub?: string };

const serviceIcons: Record<string, LucideIcon> = {
  rocket: Rocket,
  'gamepad-2': Gamepad2,
  container: Container,
  activity: Activity,
  database: Database,
  server: Server,
  shield: Shield,
  globe: Globe,
  book: BookOpen,
  lock: Lock,
};

function ServiceIcon({ icon }: { icon?: string }) {
  const Icon = icon && serviceIcons[icon] ? serviceIcons[icon] : Database;
  return <Icon className="h-6 w-6 text-accent-600 dark:text-accent-400" />;
}

// Cache human labels for IDs the user has picked, so chips show "EssentialsX"
// instead of "9089" even after the search dropdown closes.
const labelCacheStore: Record<string, string> = {};

async function searchSpiget(q: string): Promise<RemoteOption[]> {
  const query = q.trim();
  if (!query) return [];

  const fields = 'id,name,tag';
  const seen = new Set<string>();
  const merged: RemoteOption[] = [];
  const push = (d: { id: number; name: string; tag?: string }) => {
    const key = String(d.id);
    if (seen.has(key)) return;
    seen.add(key);
    merged.push({ value: key, label: d.name, sub: d.tag });
  };

  // Numeric query: also try direct resource lookup so users can paste an ID
  // straight from a spigotmc.org URL (e.g. "9089" → EssentialsX).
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

  const responses = await Promise.allSettled(reqs);
  for (const res of responses) {
    if (res.status !== 'fulfilled' || !res.value.ok) continue;
    try {
      const data = await res.value.json();
      if (Array.isArray(data)) data.forEach(push);
      else if (data && typeof data === 'object' && 'id' in data) push(data);
    } catch {
      /* ignore */
    }
  }
  return merged.slice(0, 30);
}

async function searchModrinth(q: string): Promise<RemoteOption[]> {
  if (!q.trim()) return [];
  // Inner array = OR — include Bukkit/Paper plugins so EssentialsX & friends
  // (which are listed as project_type=plugin on Modrinth) show up too.
  const facets = encodeURIComponent('[["project_type:mod","project_type:plugin"]]');
  const url = `https://api.modrinth.com/v2/search?query=${encodeURIComponent(q)}&facets=${facets}&limit=20`;
  const r = await fetch(url);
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

// Default suggestions when the search box is empty.
async function popularSpiget(): Promise<RemoteOption[]> {
  const r = await fetch(
    'https://api.spiget.org/v2/resources?size=20&sort=-downloads&fields=id,name,tag'
  );
  if (!r.ok) return [];
  const data = (await r.json()) as Array<{ id: number; name: string; tag?: string }>;
  return data.map((d) => ({ value: String(d.id), label: d.name, sub: d.tag }));
}

async function popularModrinth(): Promise<RemoteOption[]> {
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

function SearchableMultiSelect({
  v,
  deployForm,
  setDeployForm,
}: {
  v: any;
  deployForm: any;
  setDeployForm: any;
}) {
  const { t } = useTranslation();
  const raw = (deployForm.config[v.name] ?? v.default ?? '') as string;
  const selected = raw
    .split(',')
    .map((s: string) => s.trim())
    .filter(Boolean);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<RemoteOption[]>([]);
  const [popular, setPopular] = useState<RemoteOption[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);

  // Fetch popular items the first time the dropdown opens, so the user has
  // suggestions even before typing anything.
  useEffect(() => {
    if (!open || popular !== null) return;
    let cancelled = false;
    (async () => {
      try {
        const fn = v.source === 'modrinth' ? popularModrinth : popularSpiget;
        const res = await fn();
        if (cancelled) return;
        for (const r of res) labelCacheStore[r.value] = r.label;
        setPopular(res);
      } catch {
        if (!cancelled) setPopular([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, v.source]);

  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(async () => {
      const fn = v.source === 'modrinth' ? searchModrinth : searchSpiget;
      try {
        const res = await fn(query);
        if (cancelled) return;
        // Cache labels so chips render correctly later
        for (const r of res) labelCacheStore[r.value] = r.label;
        setResults(res);
      } catch {
        if (!cancelled) setResults([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, v.source]);

  // Show search results when typing, popular suggestions when empty.
  const displayed: RemoteOption[] = query.trim() ? results : popular || [];

  const setValue = (next: string[]) => {
    setDeployForm((f: any) => ({
      ...f,
      config: { ...f.config, [v.name]: next.join(',') },
    }));
  };
  const add = (val: string) => {
    if (selected.includes(val)) return;
    setValue([...selected, val]);
  };
  const remove = (val: string) => setValue(selected.filter((s) => s !== val));

  return (
    <div>
      <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
        {v.label}
      </label>
      {v.description && (
        <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-2">{v.description}</p>
      )}
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-2">
          {selected.map((val) => (
            <span
              key={val}
              className="inline-flex items-center gap-1 rounded-full bg-accent-100 dark:bg-accent-900/40 text-accent-800 dark:text-accent-200 text-xs px-2 py-1"
            >
              {labelCacheStore[val] || val}
              <button type="button" onClick={() => remove(val)} className="hover:text-red-600">
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="relative">
        <input
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          placeholder={
            v.source === 'modrinth'
              ? 'Click to browse popular Modrinth, or type to search…'
              : 'Click to browse popular Spigot, or type to search…'
          }
          className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
        />
        {open && (
          <div className="absolute z-10 mt-1 w-full max-h-64 overflow-y-auto rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 shadow-lg">
            {loading && <div className="px-3 py-2 text-xs text-zinc-500">Searching…</div>}
            {!query.trim() && popular === null && (
              <div className="px-3 py-2 text-xs text-zinc-500">Loading popular…</div>
            )}
            {!query.trim() && popular !== null && popular.length > 0 && (
              <div className="px-3 py-1.5 text-[10px] uppercase tracking-wide text-zinc-400 border-b border-zinc-200 dark:border-zinc-700">
                {t('marketplace.mostPopular')}
              </div>
            )}
            {!loading && query.trim() && results.length === 0 && (
              <div className="px-3 py-2 text-xs text-zinc-500">{t('common.noResults')}</div>
            )}
            {displayed.map((r) => (
              <button
                type="button"
                key={r.value}
                onMouseDown={(e) => {
                  e.preventDefault();
                  add(r.value);
                }}
                className="block w-full text-left px-3 py-2 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-700"
              >
                <div className="text-zinc-900 dark:text-white font-medium">{r.label}</div>
                {r.sub && <div className="text-xs text-zinc-500 truncate">{r.sub}</div>}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// Unified search that fans out to multiple sources in parallel and stores
// each pick under a different form key based on its source. Used to expose
// Spiget + Modrinth as one search box instead of two.
function UnifiedPluginSearch({
  v,
  deployForm,
  setDeployForm,
}: {
  v: any;
  deployForm: any;
  setDeployForm: any;
}) {
  const { t } = useTranslation();
  type Hit = RemoteOption & { source: 'spiget' | 'modrinth' };
  const targets: Record<string, string> = v.targets || {};
  const spigetKey = targets.spiget || 'spiget_plugins';
  const modrinthKey = targets.modrinth || 'modrinth_projects';

  const spigetSelected: string[] = ((deployForm.config[spigetKey] ?? '') as string)
    .split(',')
    .map((s: string) => s.trim())
    .filter(Boolean);
  const modrinthSelected: string[] = ((deployForm.config[modrinthKey] ?? '') as string)
    .split(',')
    .map((s: string) => s.trim())
    .filter(Boolean);

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Hit[]>([]);
  const [popular, setPopular] = useState<Hit[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);

  const tagSpiget = (rs: RemoteOption[]): Hit[] =>
    rs.map((r) => ({ ...r, source: 'spiget' as const }));
  const tagModrinth = (rs: RemoteOption[]): Hit[] =>
    rs.map((r) => ({ ...r, source: 'modrinth' as const }));

  // Lazy popular load on first open.
  useEffect(() => {
    if (!open || popular !== null) return;
    let cancelled = false;
    (async () => {
      try {
        const [s, m] = await Promise.allSettled([popularSpiget(), popularModrinth()]);
        if (cancelled) return;
        const merged: Hit[] = [
          ...(s.status === 'fulfilled' ? tagSpiget(s.value) : []),
          ...(m.status === 'fulfilled' ? tagModrinth(m.value) : []),
        ];
        for (const r of merged) labelCacheStore[`${r.source}:${r.value}`] = r.label;
        setPopular(merged);
      } catch {
        if (!cancelled) setPopular([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Live search across both APIs.
  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const [s, m] = await Promise.allSettled([searchSpiget(query), searchModrinth(query)]);
        if (cancelled) return;
        const merged: Hit[] = [
          ...(s.status === 'fulfilled' ? tagSpiget(s.value) : []),
          ...(m.status === 'fulfilled' ? tagModrinth(m.value) : []),
        ];
        for (const r of merged) labelCacheStore[`${r.source}:${r.value}`] = r.label;
        setResults(merged);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  const setKey = (key: string, vals: string[]) => {
    setDeployForm((f: any) => ({ ...f, config: { ...f.config, [key]: vals.join(',') } }));
  };
  const add = (hit: Hit) => {
    if (hit.source === 'spiget') {
      if (spigetSelected.includes(hit.value)) return;
      setKey(spigetKey, [...spigetSelected, hit.value]);
    } else {
      if (modrinthSelected.includes(hit.value)) return;
      setKey(modrinthKey, [...modrinthSelected, hit.value]);
    }
  };
  const remove = (source: 'spiget' | 'modrinth', val: string) => {
    if (source === 'spiget')
      setKey(
        spigetKey,
        spigetSelected.filter((s) => s !== val)
      );
    else
      setKey(
        modrinthKey,
        modrinthSelected.filter((s) => s !== val)
      );
  };

  const displayed = query.trim() ? results : popular || [];
  const allSelected: Array<{ source: 'spiget' | 'modrinth'; value: string }> = [
    ...spigetSelected.map((v) => ({ source: 'spiget' as const, value: v })),
    ...modrinthSelected.map((v) => ({ source: 'modrinth' as const, value: v })),
  ];

  const sourceBadge = (source: 'spiget' | 'modrinth') => (
    <span
      className={`text-[9px] uppercase font-semibold rounded px-1 py-0.5 ${source === 'spiget' ? 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300' : 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300'}`}
    >
      {source}
    </span>
  );

  return (
    <div>
      <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
        {v.label}
      </label>
      {v.description && (
        <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-2">{v.description}</p>
      )}
      {allSelected.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-2">
          {allSelected.map(({ source, value }) => (
            <span
              key={`${source}:${value}`}
              className="inline-flex items-center gap-1 rounded-full bg-accent-100 dark:bg-accent-900/40 text-accent-800 dark:text-accent-200 text-xs px-2 py-1"
            >
              {sourceBadge(source)}
              {labelCacheStore[`${source}:${value}`] || value}
              <button
                type="button"
                onClick={() => remove(source, value)}
                className="hover:text-red-600"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="relative">
        <input
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          placeholder="Click to browse popular, or type to search Spiget + Modrinth…"
          className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
        />
        {open && (
          <div className="absolute z-10 mt-1 w-full max-h-80 overflow-y-auto rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 shadow-lg">
            {loading && <div className="px-3 py-2 text-xs text-zinc-500">Searching…</div>}
            {!query.trim() && popular === null && (
              <div className="px-3 py-2 text-xs text-zinc-500">Loading popular…</div>
            )}
            {!query.trim() && popular !== null && popular.length > 0 && (
              <div className="px-3 py-1.5 text-[10px] uppercase tracking-wide text-zinc-400 border-b border-zinc-200 dark:border-zinc-700">
                {t('marketplace.mostPopular')} (Spiget + Modrinth)
              </div>
            )}
            {!loading && query.trim() && displayed.length === 0 && (
              <div className="px-3 py-2 text-xs text-zinc-500">{t('common.noResults')}</div>
            )}
            {displayed.map((r) => (
              <button
                type="button"
                key={`${r.source}:${r.value}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  add(r);
                }}
                className="block w-full text-left px-3 py-2 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-700"
              >
                <div className="flex items-center gap-2">
                  {sourceBadge(r.source)}
                  <span className="text-zinc-900 dark:text-white font-medium">{r.label}</span>
                </div>
                {r.sub && <div className="text-xs text-zinc-500 truncate">{r.sub}</div>}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ConfigField({
  v,
  deployForm,
  setDeployForm,
  t,
}: {
  v: any;
  deployForm: any;
  setDeployForm: any;
  t: any;
}) {
  const inputClass =
    'w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white';

  if (v.type === 'select') {
    return (
      <div>
        <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
          {v.label}
          {v.required && <span className="text-red-500"> *</span>}
        </label>
        <select
          value={deployForm.config[v.name] ?? v.default ?? ''}
          onChange={(e) =>
            setDeployForm((f: any) => ({ ...f, config: { ...f.config, [v.name]: e.target.value } }))
          }
          className={inputClass}
          required={v.required}
        >
          {!v.default && <option value="">--</option>}
          {v.options?.map((opt: any) => {
            const val = typeof opt === 'string' ? opt : opt.value;
            const label = typeof opt === 'string' ? opt : opt.label;
            return (
              <option key={val} value={val}>
                {label}
              </option>
            );
          })}
        </select>
      </div>
    );
  }

  if (v.type === 'searchable-multiselect') {
    if (v.targets)
      return <UnifiedPluginSearch v={v} deployForm={deployForm} setDeployForm={setDeployForm} />;
    return <SearchableMultiSelect v={v} deployForm={deployForm} setDeployForm={setDeployForm} />;
  }

  if (v.type === 'multiselect') {
    // Stored as comma-separated string so it round-trips through tfvars unchanged.
    const raw = (deployForm.config[v.name] ?? v.default ?? '') as string;
    const selected = new Set(
      raw
        .split(',')
        .map((s: string) => s.trim())
        .filter(Boolean)
    );
    const toggle = (val: string) => {
      const next = new Set(selected);
      if (next.has(val)) next.delete(val);
      else next.add(val);
      setDeployForm((f: any) => ({
        ...f,
        config: { ...f.config, [v.name]: Array.from(next).join(',') },
      }));
    };
    return (
      <div>
        <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
          {v.label}
        </label>
        {v.description && (
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-2">{v.description}</p>
        )}
        <div className="grid grid-cols-2 gap-1.5 max-h-56 overflow-y-auto rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 p-2">
          {v.options?.map((opt: any) => {
            const val = typeof opt === 'string' ? opt : opt.value;
            const label = typeof opt === 'string' ? opt : opt.label;
            return (
              <label
                key={val}
                className="flex items-center gap-2 text-sm text-zinc-900 dark:text-white cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-700/50 rounded px-1.5 py-1"
              >
                <input
                  type="checkbox"
                  checked={selected.has(val)}
                  onChange={() => toggle(val)}
                  className="rounded border-zinc-300 dark:border-zinc-600 text-accent-600 focus:ring-accent-500"
                />
                <span>{label}</span>
              </label>
            );
          })}
        </div>
      </div>
    );
  }

  if (v.type === 'boolean') {
    return (
      <div>
        <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
          {v.label}
        </label>
        <select
          value={String(deployForm.config[v.name] ?? v.default ?? false)}
          onChange={(e) =>
            setDeployForm((f: any) => ({
              ...f,
              config: { ...f.config, [v.name]: e.target.value === 'true' },
            }))
          }
          className={inputClass}
        >
          <option value="true">{t('common.yes')}</option>
          <option value="false">{t('common.no')}</option>
        </select>
      </div>
    );
  }

  return (
    <div>
      <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
        {v.label}
        {v.required && <span className="text-red-500"> *</span>}
      </label>
      <input
        type={v.type === 'password' ? 'password' : v.type === 'number' ? 'number' : 'text'}
        value={deployForm.config[v.name] ?? v.default ?? ''}
        onChange={(e) =>
          setDeployForm((f: any) => ({ ...f, config: { ...f.config, [v.name]: e.target.value } }))
        }
        placeholder={v.description}
        className={inputClass}
        required={v.required}
      />
    </div>
  );
}

export default function Marketplace() {
  const { t } = useTranslation();
  const { currentOrg } = useAuth();
  const orgId = currentOrg?.id;
  const toast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [search, setSearch] = useState('');
  const [deploySlug, setDeploySlug] = useState<string | null>(null);
  const [deployForm, setDeployForm] = useState<{
    serverId: string;
    name: string;
    config: Record<string, any>;
    provisioningMode: 'vm' | 'container';
    containerHostId: string;
  }>({
    serverId: '',
    name: '',
    config: {},
    provisioningMode: 'vm',
    containerHostId: '',
  });
  const [providerErrors, setProviderErrors] = useState<string[]>([]);

  const { data: orgSettings } = useQuery({
    queryKey: ['org-settings', orgId],
    queryFn: () => api.get<Record<string, any>>(`/orgs/${orgId}/settings`),
    enabled: !!orgId,
  });

  const { data: catalogData, isLoading } = useQuery({
    queryKey: ['catalog'],
    queryFn: () => api.get<{ catalog: any }>('/catalog'),
  });

  const { data: customTemplatesData } = useQuery({
    queryKey: ['catalog-templates', orgId],
    queryFn: () => api.get<{ templates: any[] }>(`/catalog/templates/${orgId}`),
    enabled: !!orgId,
  });

  const { data: serversData } = useQuery({
    queryKey: ['servers', orgId],
    queryFn: () => api.get<{ servers: any[] }>(`/servers/org/${orgId}`),
    enabled: !!orgId,
  });

  const deployMutation = useMutation({
    mutationFn: (data: any) => api.post(`/services/org/${orgId}`, data),
    onSuccess: (res: any) => {
      toast.success(t('marketplace.deploymentStarted'));
      queryClient.invalidateQueries({ queryKey: ['services'] });
      setDeploySlug(null);
      if (res.job?.id) navigate(`/jobs`);
    },
    onError: (err) => toast.error(err.message),
  });

  const catalog = catalogData?.catalog;
  const customTemplates = customTemplatesData?.templates || [];
  const customServices = customTemplates.map((t: any) => ({
    ...t.definition,
    slug: t.slug,
    name: t.name,
    displayName: t.name,
    description: t.description || '',
    icon: t.icon || 'Box',
    category: t.category || 'Custom',
    version: t.version,
    _isCustom: true,
  }));
  const services = [...(catalog?.services || []), ...customServices];
  const servers = (serversData?.servers || []).filter(
    (s: any) => s.status === 'READY' || s.status === 'CONNECTED'
  );
  const containerHosts = servers.map((s: any) => s.containerHost).filter(Boolean);

  const filtered = services.filter(
    (s: any) =>
      !search || (s.displayName || s.name || '').toLowerCase().includes(search.toLowerCase())
  );

  const deployingService = services.find((s: any) => s.slug === deploySlug);

  // Find selected server's provider info to determine infra fields
  const selectedServer = servers.find((s: any) => s.id === deployForm.serverId);

  // Split service variables into visible vs auto-generated
  const allVars: any[] = deployingService?.variables || [];
  const showWhenSatisfied = (v: any): boolean => {
    if (!v.showWhen) return true;
    const currentVal =
      deployForm.config[v.showWhen.field] ??
      allVars.find((av: any) => av.name === v.showWhen.field)?.default;
    const expected = v.showWhen.value;
    return Array.isArray(expected) ? expected.includes(currentVal) : currentVal === expected;
  };
  const autoGenVars = allVars.filter((v: any) => {
    if (!v.generate || v.type !== 'password') return false;
    return showWhenSatisfied(v);
  });
  // Variables that are managed by another field's `targets` map should not
  // render on their own — the unified field writes to them directly.
  const targetedNames = new Set<string>();
  for (const av of allVars) {
    if (av.targets && typeof av.targets === 'object') {
      for (const tname of Object.values(av.targets)) targetedNames.add(tname as string);
    }
  }

  // Filter out variables with showWhen conditions that are not met
  const isVarVisible = (v: any) => {
    if (v.generate && v.type === 'password') return false;
    if (targetedNames.has(v.name)) return false;
    return showWhenSatisfied(v);
  };
  const visibleVars = allVars.filter(isVarVisible);
  const requiredVars = visibleVars.filter((v: any) => v.required);
  const optionalVars = visibleVars.filter((v: any) => !v.required);

  // If service defines its own VISIBLE IP variables, hide the standard infra IP/VM ID fields
  const hasOwnIpVars = visibleVars.some((v: any) => v.name.includes('ip_address'));

  // Detect VM prefixes for per-VM SSH key fields based on VISIBLE variables
  const vmPrefixes: string[] = visibleVars
    .map((v: any) => v.name.match(/^(.+)_ip_address$/)?.[1])
    .filter(Boolean);

  const [showAdvanced, setShowAdvanced] = useState(false);

  // Fetch next VM ID and storage pools when server is selected (Proxmox only)
  const [storagePools, setStoragePools] = useState<
    { id: string; type: string; availableGB: number; totalGB: number }[]
  >([]);
  useEffect(() => {
    if (!selectedServer?.providerId || !orgId) return;
    setProviderErrors([]);

    api
      .get<{ vmId: number }>(`/providers/${orgId}/${selectedServer.providerId}/next-vmid`)
      .then((res) => {
        setDeployForm((f) => ({
          ...f,
          config: { ...f.config, vm_id: f.config.vm_id || String(res.vmId) },
        }));
      })
      .catch((err) => {
        setProviderErrors((prev) => [
          ...prev,
          t('marketplace.errorNextVmid', { message: err.message }),
        ]);
      });

    // Auto-suggest next available IP from deployed services
    api
      .get<{ services: any[] }>(`/services/org/${orgId}`)
      .then((res) => {
        const ips = (res.services || [])
          .map((s: any) => s.ipAddress)
          .filter(Boolean)
          .map((ip: string) => ip.replace(/\/\d+$/, ''));
        if (ips.length > 0) {
          const lastOctets = ips
            .map((ip: string) => parseInt(ip.split('.')[3]))
            .sort((a: number, b: number) => a - b);
          const nextOctet = (lastOctets[lastOctets.length - 1] || 100) + 10;
          const prefix = ips[0].split('.').slice(0, 3).join('.');
          const suggestedIp = `${prefix}.${nextOctet}`;
          setDeployForm((f) => ({
            ...f,
            config: { ...f.config, ip_address: f.config.ip_address || suggestedIp },
          }));
        }
      })
      .catch((err) => {
        setProviderErrors((prev) => [
          ...prev,
          t('marketplace.errorIpSuggestion', { message: err.message }),
        ]);
      });

    api
      .get<{ pools: typeof storagePools }>(
        `/providers/${orgId}/${selectedServer.providerId}/storage-pools`
      )
      .then((res) => {
        const pools = res.pools || [];
        setStoragePools(pools);
        if (pools.length > 0) {
          setDeployForm((f) => ({
            ...f,
            config: { ...f.config, storage_pool: f.config.storage_pool || pools[0].id },
          }));
        }
      })
      .catch((err) => {
        setStoragePools([]);
        setProviderErrors((prev) => [
          ...prev,
          t('marketplace.errorStoragePools', { message: err.message }),
        ]);
      });
  }, [selectedServer?.providerId, orgId, t]);

  const deployErrors = useMemo(() => {
    const errors: Record<string, string> = {};
    if (!deployForm.name.trim()) errors.name = t('common.required');
    if (!deployForm.serverId) errors.serverId = t('common.required');
    if (deployForm.provisioningMode === 'container') {
      if (!deployForm.containerHostId) errors.containerHostId = t('common.required');
    } else if (!hasOwnIpVars && deployForm.serverId && !deployForm.config.ip_address?.trim()) {
      errors.ip_address = t('common.required');
    }
    if (storagePools.length > 0 && deployForm.serverId && !deployForm.config.storage_pool) {
      errors.storage_pool = t('common.required');
    }
    return errors;
  }, [deployForm, hasOwnIpVars, storagePools, t]);

  const selectedServerName = servers.find((s: any) => s.id === deployForm.serverId)?.name;

  return (
    <div>
      <div className="mb-8">
        <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
          {t('marketplace.title')}
        </h1>
        <div className="mt-4 relative max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('marketplace.searchPlaceholder')}
            className="w-full pl-10 pr-4 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white focus:border-accent-500 focus:ring-1 focus:ring-accent-500"
          />
        </div>
      </div>

      {isLoading ? (
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          <CardSkeleton />
          <CardSkeleton />
          <CardSkeleton />
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl bg-white dark:bg-zinc-900 p-12 text-center border border-zinc-200 dark:border-zinc-800">
          <Database className="mx-auto h-12 w-12 text-zinc-400 dark:text-zinc-600" />
          <p className="mt-3 text-zinc-500 dark:text-zinc-400">{t('common.noResults')}</p>
        </div>
      ) : (
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((service: any) => (
            <div
              key={service.slug}
              className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800 flex flex-col"
            >
              <div className="flex items-start gap-4 mb-4">
                <div className="rounded-lg bg-accent-100 dark:bg-accent-900/40 p-3 shrink-0">
                  <ServiceIcon icon={service.icon} />
                </div>
                <div className="min-w-0">
                  <h3 className="font-semibold text-zinc-900 dark:text-white">
                    {t(`catalog.${service.slug}.name`, {
                      defaultValue: service.displayName || service.name,
                    })}
                  </h3>
                  <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400 line-clamp-2">
                    {t(`catalog.${service.slug}.description`, {
                      defaultValue: service.description,
                    })}
                  </p>
                </div>
              </div>

              {service.resources && (
                <div className="flex gap-3 text-xs text-zinc-500 dark:text-zinc-400 mb-4">
                  <span className="flex items-center gap-1">
                    <Cpu className="w-3 h-3" />
                    {service.resources.minCores} {t('marketplace.cores')}
                  </span>
                  <span className="flex items-center gap-1">
                    <MemoryStick className="w-3 h-3" />
                    {Math.round((service.resources.minMemoryMB || 0) / 1024)}G
                  </span>
                  <span className="flex items-center gap-1">
                    <HardDrive className="w-3 h-3" />
                    {service.resources.minDiskGB}G
                  </span>
                </div>
              )}

              <div className="mt-auto flex items-center justify-between">
                <span className="text-xs text-zinc-400">v{service.version}</span>
                <button
                  onClick={() => {
                    setDeploySlug(service.slug);
                    setDeployForm({
                      serverId: '',
                      name: service.displayName || service.name,
                      config: {},
                      provisioningMode: 'vm',
                      containerHostId: '',
                    });
                  }}
                  className="rounded-lg bg-accent-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-accent-700 transition-colors"
                >
                  {t('marketplace.deploy')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Deploy Modal */}
      {deploySlug && deployingService && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 w-full max-w-lg max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between p-6 pb-0">
              <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
                {t('common.deploy')} {deployingService.displayName || deployingService.name}
              </h2>
              <button
                onClick={() => setDeploySlug(null)}
                className="text-zinc-400 hover:text-zinc-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                // Materialize defaults for any visible variable the user did
                // not explicitly touch. The form inputs display `v.default`
                // visually but never write it back into deployForm.config, so
                // without this merge fields the user leaves alone get sent
                // as `undefined` and persist as null in services.config.
                // User-typed values always win.
                const finalConfig: Record<string, any> = {};
                for (const v of visibleVars) {
                  if (v.default !== undefined && v.default !== null && v.default !== '') {
                    finalConfig[v.name] = v.default;
                  }
                }
                Object.assign(finalConfig, deployForm.config);
                deployMutation.mutate({
                  orgId,
                  serverId: deployForm.serverId,
                  catalogSlug: deploySlug,
                  name: deployForm.name,
                  config: finalConfig,
                  provisioningMode: deployForm.provisioningMode,
                  containerHostId:
                    deployForm.provisioningMode === 'container'
                      ? deployForm.containerHostId
                      : undefined,
                });
              }}
              className="flex flex-col flex-1 min-h-0"
            >
              <div className="overflow-y-auto flex-1 p-6 space-y-4">
                {providerErrors.length > 0 && (
                  <div className="rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 px-3 py-2 text-sm text-red-700 dark:text-red-300 space-y-1">
                    {providerErrors.map((err, idx) => (
                      <p key={idx}>{err}</p>
                    ))}
                  </div>
                )}

                <div>
                  <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                    {t('common.name')}
                  </label>
                  <input
                    type="text"
                    value={deployForm.name}
                    onChange={(e) => setDeployForm((f) => ({ ...f, name: e.target.value }))}
                    className={clsx(
                      'w-full rounded-lg border px-3 py-2 text-zinc-900 dark:text-white bg-white dark:bg-zinc-800',
                      deployErrors.name
                        ? 'border-red-500 focus:border-red-500 focus:ring-red-500'
                        : 'border-zinc-300 dark:border-zinc-700 focus:border-accent-500 focus:ring-accent-500'
                    )}
                    required
                  />
                  {deployErrors.name && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {deployErrors.name}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                    {t('marketplace.selectServer')}
                  </label>
                  <select
                    value={deployForm.serverId}
                    onChange={(e) => {
                      const serverId = e.target.value;
                      const server = servers.find((s: any) => s.id === serverId);
                      setDeployForm((f) => ({
                        ...f,
                        serverId,
                        containerHostId: server?.containerHost?.id || '',
                      }));
                    }}
                    className={clsx(
                      'w-full rounded-lg border px-3 py-2 text-zinc-900 dark:text-white bg-white dark:bg-zinc-800',
                      deployErrors.serverId
                        ? 'border-red-500 focus:border-red-500 focus:ring-red-500'
                        : 'border-zinc-300 dark:border-zinc-700 focus:border-accent-500 focus:ring-accent-500'
                    )}
                    required
                  >
                    <option value="">--</option>
                    {servers.map((s: any) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.ipAddress})
                      </option>
                    ))}
                  </select>
                  {deployErrors.serverId && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {deployErrors.serverId}
                    </p>
                  )}
                </div>

                {/* Provisioning mode selector */}
                {deployForm.serverId && (
                  <div>
                    <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                      {t('marketplace.provisioningMode', { defaultValue: 'Provisioning mode' })}
                    </label>
                    <div className="flex gap-3">
                      <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
                        <input
                          type="radio"
                          value="vm"
                          checked={deployForm.provisioningMode === 'vm'}
                          onChange={(e) =>
                            setDeployForm((f) => ({
                              ...f,
                              provisioningMode: e.target.value as 'vm' | 'container',
                            }))
                          }
                          className="text-accent-600 focus:ring-accent-500"
                        />
                        {t('marketplace.vmMode', { defaultValue: 'Dedicated VM' })}
                      </label>
                      <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
                        <input
                          type="radio"
                          value="container"
                          checked={deployForm.provisioningMode === 'container'}
                          onChange={(e) =>
                            setDeployForm((f) => ({
                              ...f,
                              provisioningMode: e.target.value as 'vm' | 'container',
                            }))
                          }
                          className="text-accent-600 focus:ring-accent-500"
                        />
                        {t('marketplace.containerMode', {
                          defaultValue: 'Container on shared host',
                        })}
                      </label>
                    </div>
                  </div>
                )}

                {/* Container host selector */}
                {deployForm.serverId && deployForm.provisioningMode === 'container' && (
                  <div>
                    <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                      {t('marketplace.containerHost', { defaultValue: 'Container host' })}
                    </label>
                    <select
                      value={deployForm.containerHostId}
                      onChange={(e) =>
                        setDeployForm((f) => ({ ...f, containerHostId: e.target.value }))
                      }
                      className={clsx(
                        'w-full rounded-lg border px-3 py-2 text-zinc-900 dark:text-white bg-white dark:bg-zinc-800',
                        deployErrors.containerHostId
                          ? 'border-red-500 focus:border-red-500 focus:ring-red-500'
                          : 'border-zinc-300 dark:border-zinc-700 focus:border-accent-500 focus:ring-accent-500'
                      )}
                      required
                    >
                      <option value="">--</option>
                      {containerHosts.map((h: any) => (
                        <option key={h.id} value={h.id}>
                          {h.name} ({h.ipAddress})
                        </option>
                      ))}
                    </select>
                    {deployErrors.containerHostId && (
                      <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                        {deployErrors.containerHostId}
                      </p>
                    )}
                    {containerHosts.length === 0 && (
                      <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                        {t('marketplace.noContainerHost', {
                          defaultValue:
                            'No container host available. Deploy a Container Host service first.',
                        })}
                      </p>
                    )}
                  </div>
                )}

                {/* Storage pool selector */}
                {deployForm.serverId &&
                  deployForm.provisioningMode === 'vm' &&
                  storagePools.length > 0 && (
                    <div>
                      <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                        {t('marketplace.storagePool')}
                      </label>
                      <select
                        value={deployForm.config.storage_pool ?? ''}
                        onChange={(e) =>
                          setDeployForm((f) => ({
                            ...f,
                            config: { ...f.config, storage_pool: e.target.value },
                          }))
                        }
                        className={clsx(
                          'w-full rounded-lg border px-3 py-2 text-zinc-900 dark:text-white bg-white dark:bg-zinc-800',
                          deployErrors.storage_pool
                            ? 'border-red-500 focus:border-red-500 focus:ring-red-500'
                            : 'border-zinc-300 dark:border-zinc-700 focus:border-accent-500 focus:ring-accent-500'
                        )}
                      >
                        {storagePools.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.id} ({p.type} — {p.availableGB}GB free / {p.totalGB}GB)
                          </option>
                        ))}
                      </select>
                      {deployErrors.storage_pool && (
                        <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                          {deployErrors.storage_pool}
                        </p>
                      )}
                    </div>
                  )}

                {/* Standard infrastructure fields — only for VM-mode single-VM services */}
                {deployForm.serverId && deployForm.provisioningMode === 'vm' && !hasOwnIpVars && (
                  <>
                    <div>
                      <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                        {t('marketplace.ipAddress')}
                      </label>
                      <input
                        type="text"
                        value={deployForm.config.ip_address ?? ''}
                        onChange={(e) =>
                          setDeployForm((f) => ({
                            ...f,
                            config: { ...f.config, ip_address: e.target.value },
                          }))
                        }
                        placeholder={t('common.eg', { example: '10.0.0.20/24' })}
                        className={clsx(
                          'w-full rounded-lg border px-3 py-2 text-zinc-900 dark:text-white bg-white dark:bg-zinc-800',
                          deployErrors.ip_address
                            ? 'border-red-500 focus:border-red-500 focus:ring-red-500'
                            : 'border-zinc-300 dark:border-zinc-700 focus:border-accent-500 focus:ring-accent-500'
                        )}
                        required
                      />
                      {deployErrors.ip_address && (
                        <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                          {deployErrors.ip_address}
                        </p>
                      )}
                    </div>
                    <details className="text-sm">
                      <summary className="cursor-pointer text-zinc-500 dark:text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-300">
                        {t('marketplace.advancedInfra')} (
                        {[
                          deployForm.config.gateway
                            ? 'GW: ' + deployForm.config.gateway
                            : orgSettings?.defaultGateway
                              ? 'GW: ' + orgSettings.defaultGateway
                              : 'GW: auto',
                          deployForm.config.vm_id
                            ? 'VM ID: ' + deployForm.config.vm_id
                            : 'VM ID: Auto',
                        ].join(', ')}
                        )
                      </summary>
                      <div className="mt-2 grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1">
                            {t('marketplace.gateway')}
                          </label>
                          <input
                            type="text"
                            value={deployForm.config.gateway ?? ''}
                            onChange={(e) =>
                              setDeployForm((f) => ({
                                ...f,
                                config: { ...f.config, gateway: e.target.value },
                              }))
                            }
                            placeholder={
                              orgSettings?.defaultGateway || t('common.eg', { example: '10.0.0.1' })
                            }
                            className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-xs text-zinc-900 dark:text-white"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1">
                            {t('marketplace.vmIdLabel')}
                          </label>
                          <input
                            type="number"
                            value={deployForm.config.vm_id ?? ''}
                            onChange={(e) =>
                              setDeployForm((f) => ({
                                ...f,
                                config: { ...f.config, vm_id: e.target.value },
                              }))
                            }
                            placeholder={t('common.auto')}
                            className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-xs text-zinc-900 dark:text-white"
                          />
                        </div>
                      </div>
                    </details>
                  </>
                )}

                {/* SSH Public Key(s) for debug access */}
                {deployForm.serverId && deployForm.provisioningMode === 'vm' && (
                  <details className="text-sm">
                    <summary className="cursor-pointer text-zinc-500 dark:text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-300">
                      {vmPrefixes.length >= 2
                        ? t('marketplace.sshPublicKeys')
                        : t('marketplace.sshPublicKey')}
                    </summary>
                    <div className="mt-2 space-y-2">
                      {vmPrefixes.length >= 2 ? (
                        vmPrefixes.map((prefix) => (
                          <div key={prefix}>
                            <label className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1">
                              {prefix.toUpperCase()} VM
                            </label>
                            <textarea
                              value={deployForm.config[`${prefix}_ssh_public_key`] ?? ''}
                              onChange={(e) =>
                                setDeployForm((f) => ({
                                  ...f,
                                  config: {
                                    ...f.config,
                                    [`${prefix}_ssh_public_key`]: e.target.value,
                                  },
                                }))
                              }
                              placeholder={t('marketplace.sshPlaceholderVm', {
                                prefix: prefix.toUpperCase(),
                              })}
                              rows={2}
                              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-xs font-mono text-zinc-900 dark:text-white"
                            />
                          </div>
                        ))
                      ) : (
                        <textarea
                          value={deployForm.config.ssh_public_key ?? ''}
                          onChange={(e) =>
                            setDeployForm((f) => ({
                              ...f,
                              config: { ...f.config, ssh_public_key: e.target.value },
                            }))
                          }
                          placeholder={t('marketplace.sshPlaceholder')}
                          rows={2}
                          className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-xs font-mono text-zinc-900 dark:text-white"
                        />
                      )}
                    </div>
                  </details>
                )}

                {/* Auto-generated passwords notice */}
                {autoGenVars.length > 0 && (
                  <div className="rounded-lg bg-accent-50 dark:bg-accent-900/20 border border-accent-200 dark:border-accent-800 px-3 py-2 text-sm text-accent-700 dark:text-accent-300">
                    {t('marketplace.autoGenPasswords', { count: autoGenVars.length })}
                  </div>
                )}

                {/* Required service variables */}
                {requiredVars.length > 0 && (
                  <>
                    {requiredVars.map((v: any) => (
                      <ConfigField
                        key={v.name}
                        v={v}
                        deployForm={deployForm}
                        setDeployForm={setDeployForm}
                        t={t}
                      />
                    ))}
                  </>
                )}

                {/* Optional service variables in collapsible section */}
                {optionalVars.length > 0 && (
                  <div className="border border-zinc-200 dark:border-zinc-700 rounded-lg">
                    <button
                      type="button"
                      onClick={() => setShowAdvanced(!showAdvanced)}
                      className="w-full flex items-center justify-between px-3 py-2 text-sm font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                    >
                      <span>{t('marketplace.advanced', { count: optionalVars.length })}</span>
                      <ChevronDown
                        className={`w-4 h-4 transition-transform ${showAdvanced ? 'rotate-180' : ''}`}
                      />
                    </button>
                    {showAdvanced && (
                      <div className="px-3 pb-3 space-y-3">
                        {optionalVars.map((v: any) => (
                          <ConfigField
                            key={v.name}
                            v={v}
                            deployForm={deployForm}
                            setDeployForm={setDeployForm}
                            t={t}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="sticky bottom-0 bg-white dark:bg-zinc-900 border-t border-zinc-200 dark:border-zinc-800 p-4 space-y-3">
                <div className="text-sm text-zinc-600 dark:text-zinc-400">
                  <span className="font-medium text-zinc-900 dark:text-white">
                    {t('marketplace.summary', { defaultValue: 'Deploy summary' })}:
                  </span>{' '}
                  {selectedServerName ? (
                    <>
                      {deployingService?.displayName || deployingService?.name} →{' '}
                      {selectedServerName}
                      {deployForm.provisioningMode === 'container' ? (
                        ` (container${deployForm.containerHostId ? ` @ ${containerHosts.find((h: any) => h.id === deployForm.containerHostId)?.name || deployForm.containerHostId}` : ''})`
                      ) : (
                        <>
                          {deployForm.config.ip_address && ` @ ${deployForm.config.ip_address}`}
                          {deployForm.config.storage_pool && ` (${deployForm.config.storage_pool})`}
                        </>
                      )}
                    </>
                  ) : (
                    <span className="text-zinc-400">
                      {t('marketplace.selectServerToSeeSummary', {
                        defaultValue: 'Select a target server',
                      })}
                    </span>
                  )}
                </div>
                <div className="flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setDeploySlug(null)}
                    className="px-4 py-2 text-sm text-zinc-600 dark:text-zinc-400 hover:text-zinc-800"
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={
                      deployMutation.isPending ||
                      providerErrors.length > 0 ||
                      Object.keys(deployErrors).length > 0
                    }
                    className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
                  >
                    {deployMutation.isPending ? t('marketplace.deploying') : t('common.deploy')}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
