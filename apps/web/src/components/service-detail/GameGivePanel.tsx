import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { ChevronDown, ChevronRight, Gift } from 'lucide-react';

// ---------------- Minecraft give items panel ----------------

export function GameGivePanel({ serviceId }: { serviceId: string }) {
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
    <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 text-lg font-semibold text-zinc-900 dark:text-white"
      >
        {open ? <ChevronDown className="w-5 h-5" /> : <ChevronRight className="w-5 h-5" />}
        <Gift className="w-5 h-5" />
        {t('services.giveTitle', { defaultValue: 'Give items' })}
      </button>

      {open && (
        <div className="mt-4 space-y-3">
          {onlinePlayers.length === 0 ? (
            <p className="text-sm text-zinc-400 italic">
              {t('services.warpsNoOnline', { defaultValue: 'no players online' })}
            </p>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <span className="text-sm text-zinc-500 dark:text-zinc-400">
                  {t('services.warpsTeleportAs', { defaultValue: 'Player:' })}
                </span>
                <select
                  value={selectedPlayer}
                  onChange={(e) => setSelectedPlayer(e.target.value)}
                  className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-zinc-900 dark:text-white"
                >
                  {onlinePlayers.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-sm text-zinc-500 dark:text-zinc-400">
                  {t('services.giveItem', { defaultValue: 'Item:' })}
                </span>
                <input
                  type="text"
                  value={item}
                  onChange={(e) => setItem(e.target.value)}
                  placeholder="minecraft:diamond_sword"
                  className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-zinc-900 dark:text-white text-sm"
                />
              </div>

              <div className="flex items-center gap-2">
                <span className="text-sm text-zinc-500 dark:text-zinc-400">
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
                  className="w-20 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-zinc-900 dark:text-white text-sm"
                />
              </div>

              <button
                onClick={give}
                disabled={giving || !selectedPlayer || !item.trim()}
                className="mt-2 px-4 py-2 rounded-lg bg-accent-600 hover:bg-accent-600 disabled:bg-zinc-400 text-white text-sm font-medium transition-colors"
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
