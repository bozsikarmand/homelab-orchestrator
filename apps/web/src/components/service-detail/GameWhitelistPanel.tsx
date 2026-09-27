import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { ChevronDown, ChevronRight, UserCheck, RefreshCw, Plus, Trash2 } from 'lucide-react';

// ---------------- Minecraft whitelist panel ----------------

interface WhitelistPlayer {
  uuid: string;
  name: string;
}

export function GameWhitelistPanel({ serviceId }: { serviceId: string }) {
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
    <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-4">
        <button
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-2 text-lg font-semibold text-zinc-900 dark:text-white"
        >
          {open ? <ChevronDown className="w-5 h-5" /> : <ChevronRight className="w-5 h-5" />}
          <UserCheck className="w-5 h-5" />
          {t('services.whitelistTitle', { defaultValue: 'Whitelist' })}
          {players && (
            <span className="ml-1 text-zinc-500 text-sm font-normal">({players.length})</span>
          )}
        </button>
        {open && (
          <button
            onClick={refresh}
            disabled={loading}
            className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
            title={t('common.refresh', { defaultValue: 'Refresh' })}
          >
            <RefreshCw className={`w-4 h-4 text-zinc-500 ${loading ? 'animate-spin' : ''}`} />
          </button>
        )}
      </div>

      {open && (
        <>
          {/* Enforcement toggle */}
          <div className="flex items-center justify-between mb-4 p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800">
            <div>
              <div className="font-medium text-zinc-900 dark:text-white">
                {t('services.whitelistEnforce', { defaultValue: 'Enforce whitelist' })}
              </div>
              <div className="text-xs text-zinc-500 dark:text-zinc-500 mt-0.5">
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
                enabled ? 'bg-accent-600' : 'bg-zinc-300 dark:bg-zinc-600'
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
              className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              maxLength={32}
            />
            <button
              type="submit"
              disabled={adding || !newName.trim()}
              className="px-3 py-2 text-sm rounded-lg bg-accent-600 hover:bg-accent-700 disabled:bg-zinc-400 disabled:cursor-not-allowed text-white flex items-center gap-1"
            >
              <Plus className="w-4 h-4" />
              {t('common.add', { defaultValue: 'Add' })}
            </button>
          </form>

          {/* Player list */}
          {players === null ? (
            <p className="text-sm text-zinc-500">{t('common.loading')}</p>
          ) : players.length === 0 ? (
            <p className="text-sm text-zinc-500 dark:text-zinc-500">
              {t('services.whitelistEmpty', { defaultValue: 'No players on the whitelist yet.' })}
            </p>
          ) : (
            <ul className="divide-y divide-zinc-200 dark:divide-zinc-800 rounded-lg border border-zinc-200 dark:border-zinc-800 overflow-hidden">
              {players.map((p) => (
                <li
                  key={p.uuid || p.name}
                  className="flex items-center justify-between px-3 py-2 bg-zinc-50 dark:bg-zinc-800/50"
                >
                  <div>
                    <div className="font-medium text-zinc-900 dark:text-white">{p.name}</div>
                    {p.uuid && <div className="text-xs text-zinc-500 font-mono">{p.uuid}</div>}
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
