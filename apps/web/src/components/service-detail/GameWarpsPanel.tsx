import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { ChevronDown, ChevronRight, MapPin, Play, RefreshCw } from 'lucide-react';

interface Warp {
  name: string;
  world: string;
  x: number;
  y: number;
  z: number;
}

function warpToBluemapHash(w: Warp): string {
  return `#${encodeURIComponent(w.world)}:${w.x.toFixed(0)}:${w.y.toFixed(0)}:${w.z.toFixed(0)}:2:0:0:0:perspective`;
}

export default function GameWarpsPanel({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [warps, setWarps] = useState<Warp[] | null>(null);
  const [hasBluemap, setHasBluemap] = useState(false);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [onlinePlayers, setOnlinePlayers] = useState<string[]>([]);
  const [selectedPlayer, setSelectedPlayer] = useState('');
  const [teleporting, setTeleporting] = useState(false);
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
      if (playersRes.players.length > 0 && !playersRes.players.includes(selectedPlayer)) {
        setSelectedPlayer(playersRes.players[0]);
      } else if (playersRes.players.length === 0) {
        setSelectedPlayer('');
      }
      setIframeLoaded(false);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && warps === null) refresh();
  }, [open]);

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
        /* ignore */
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
      toast.error(t('services.warpsNoPlayer', { defaultValue: 'Pick an online player first.' }));
      return;
    }
    setTeleporting(true);
    try {
      await api.post(`/services/${serviceId}/teleport`, { player: selectedPlayer, warp: warpName });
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

  useEffect(() => {
    if (!hasBluemap || !warps || warps.length === 0) return;
    if (!iframeLoaded) return;
    const w = warps[selectedIdx];
    if (!w) return;
    const iframe = iframeRef.current;
    if (!iframe || !iframe.contentWindow) return;
    try {
      iframe.contentWindow.location.hash = warpToBluemapHash(w);
    } catch {
      /* ignore */
    }
  }, [selectedIdx, warps, hasBluemap, iframeLoaded]);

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
                /* ignore */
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
                      className={`flex items-stretch rounded-lg overflow-hidden transition-colors ${isSelected ? 'bg-brand-600/20 border border-brand-500' : 'bg-gray-50 dark:bg-gray-800 border border-transparent hover:bg-gray-100 dark:hover:bg-gray-700'}`}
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
