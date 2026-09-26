import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { ChevronDown, ChevronRight, MapPin, RefreshCw, Play } from 'lucide-react';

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

export function GameWarpsPanel({ serviceId }: { serviceId: string }) {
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
    <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-4">
        <button
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-2 text-lg font-semibold text-zinc-900 dark:text-white"
        >
          {open ? <ChevronDown className="w-5 h-5" /> : <ChevronRight className="w-5 h-5" />}
          <MapPin className="w-5 h-5" />
          {t('services.warpsTitle', { defaultValue: 'Saved locations (EssentialsX warps)' })}
          {warps && (
            <span className="ml-1 text-zinc-400 text-sm font-normal">({warps.length})</span>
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
          {warps === null ? (
            <p className="text-sm text-zinc-400">{t('common.loading')}</p>
          ) : warps.length === 0 ? (
            <p className="text-sm text-zinc-500 dark:text-zinc-400">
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
                <span className="text-zinc-500 dark:text-zinc-400">
                  {t('services.warpsTeleportAs', { defaultValue: 'Teleport as:' })}
                </span>
                {onlinePlayers.length === 0 ? (
                  <span className="text-zinc-400 italic">
                    {t('services.warpsNoOnline', { defaultValue: 'no players online' })}
                  </span>
                ) : (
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
                          ? 'bg-accent-600/20 border border-accent-500'
                          : 'bg-zinc-50 dark:bg-zinc-800 border border-transparent hover:bg-zinc-100 dark:hover:bg-zinc-700'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedIdx(i)}
                        className="flex-1 text-left p-3"
                      >
                        <div className="font-medium text-zinc-900 dark:text-white">{w.name}</div>
                        <div className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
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
                        className="px-3 flex items-center justify-center text-accent-600 hover:bg-accent-600/10 disabled:text-zinc-400 disabled:hover:bg-transparent disabled:cursor-not-allowed"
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
                <div className="mt-4 pt-4 border-t border-zinc-200 dark:border-zinc-800">
                  <div className="text-sm font-medium text-zinc-900 dark:text-white mb-2">
                    {t('services.coordsTitle', { defaultValue: 'Teleport to coordinates' })}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-sm">
                    {mapCoords ? (
                      <span className="font-mono text-zinc-700 dark:text-zinc-300">
                        {worldToDimension(mapCoords.world)} · {mapCoords.x}, {mapCoords.z}
                      </span>
                    ) : (
                      <span className="text-zinc-400 italic">
                        {t('services.coordsClickHint', {
                          defaultValue: 'Click a spot on the map to pick it',
                        })}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={teleportToCoords}
                      disabled={tpCoords || !selectedPlayer || !mapCoords}
                      className="ml-auto rounded-lg bg-accent-600 px-3 py-1 text-white hover:bg-accent-700 disabled:bg-zinc-300 dark:disabled:bg-zinc-700 disabled:cursor-not-allowed"
                    >
                      {tpCoords
                        ? t('common.loading')
                        : t('services.coordsAction', { defaultValue: 'Teleport here' })}
                    </button>
                  </div>
                  <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">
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
            <p className="mt-3 text-xs text-zinc-500">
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
