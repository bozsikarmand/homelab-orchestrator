import { serviceRepository } from '../../repositories/service.js';
import { logger } from '../../lib/logger.js';
import { Router } from 'express';
import { z } from 'zod';
import { requireServiceAccess } from '../../middleware/rbac.js';
import { AppError } from '../../middleware/error.js';
import { auditRequest } from '../../services/audit.js';
import {
  listInstalledPlugins,
  installPlugin,
  uninstallPlugin,
  uninstallAllPlugins,
  type SshTarget,
} from '../../services/game-plugins.js';
import { listWarps, detectBluemap, getCachedWarps } from '../../services/game-warps.js';
import type { Warp } from '../../services/game-warps.js';
import {
  listWhitelist,
  addWhitelist,
  removeWhitelist,
  getWhitelistEnabled,
  setWhitelistEnabled,
} from '../../services/game-whitelist.js';
import {
  getOnlinePlayers,
  teleportPlayerToWarp,
  bringEntitiesToPlayer,
  teleportPlayerToCoords,
  rconCli,
} from '../../services/game-rcon.js';

export const gameRouter: Router = Router();

async function loadGameServerForPlugins(
  serviceId: string
): Promise<{ target: SshTarget; gameType?: string }> {
  const service = await serviceRepository.findUnique({
    where: { id: serviceId },
    include: { server: { include: { provider: true } } },
  });
  if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
  if (service.catalogSlug !== 'game-server') {
    throw new AppError(
      400,
      'Plugin management is only available for game-server',
      'NOT_GAME_SERVER'
    );
  }
  if (!service.ipAddress) throw new AppError(400, 'Service has no IP address', 'NO_IP');
  if (service.status !== 'RUNNING') {
    throw new AppError(400, `Service must be RUNNING (current: ${service.status})`, 'NOT_RUNNING');
  }
  const creds = service.server.provider.credentials as Record<string, unknown>;
  const ip = service.ipAddress.includes('/') ? service.ipAddress.split('/')[0] : service.ipAddress;
  const cfg = (service.config as Record<string, unknown>) || {};
  return {
    target: { ip, jumpHost: creds.sshJumpHost ? String(creds.sshJumpHost) : undefined },
    gameType: typeof cfg.game_type === 'string' ? cfg.game_type : undefined,
  };
}

// --- Game-server plugin/mod management ---

gameRouter.get('/:id/plugins', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { target } = await loadGameServerForPlugins(serviceId);
    const plugins = await listInstalledPlugins(target);
    res.json({ plugins });
  } catch (err) {
    next(err);
  }
});

const installPluginSchema = z.object({
  source: z.enum(['spiget', 'modrinth']),
  id: z.string().min(1).max(200),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional(),
});

gameRouter.post('/:id/plugins', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { source, id, sha256 } = installPluginSchema.parse(req.body);
    const { target, gameType } = await loadGameServerForPlugins(serviceId);
    const result = await installPlugin(target, source, id, { gameType, sha256 });
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { pluginInstall: { source, id, filename: result.filename } },
    });
    res.json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
});

gameRouter.delete('/:id/plugins', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { target } = await loadGameServerForPlugins(serviceId);
    await uninstallAllPlugins(target);
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { pluginUninstall: 'all' },
    });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// --- EssentialsX warps ---

gameRouter.get('/:id/warps', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { target } = await loadGameServerForPlugins(serviceId);
    const [warps, bluemap] = await Promise.all([listWarps(target), detectBluemap(target)]);
    res.json({ warps, bluemap });
  } catch (err) {
    next(err);
  }
});

// --- Minecraft online players + warp teleport ---

gameRouter.get('/:id/players', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { target } = await loadGameServerForPlugins(serviceId);
    const players = await getOnlinePlayers(target);
    res.json({ players });
  } catch (err) {
    next(err);
  }
});

const teleportSchema = z.object({
  player: z.string().min(1).max(32),
  warp: z.string().min(1).max(255),
});

gameRouter.post('/:id/teleport', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { player, warp } = teleportSchema.parse(req.body);
    const { target } = await loadGameServerForPlugins(serviceId);
    const message = await teleportPlayerToWarp(target, player, warp);
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { warpTeleport: { player, warp } },
    });
    res.json({ success: true, message });
  } catch (err) {
    next(err);
  }
});

const teleportCoordsSchema = z.object({
  player: z.string().min(1).max(32),
  x: z.number().finite(),
  z: z.number().finite(),
  dimension: z.enum(['overworld', 'the_nether', 'the_end']).optional(),
});

gameRouter.post('/:id/teleport-coords', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { player, x, z, dimension } = teleportCoordsSchema.parse(req.body);
    const { target } = await loadGameServerForPlugins(serviceId);
    const message = await teleportPlayerToCoords(target, player, x, z, dimension);
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { coordTeleport: { player, x, z, dimension: dimension ?? 'overworld' } },
    });
    res.json({ success: true, message });
  } catch (err) {
    next(err);
  }
});

const bringEntitySchema = z.object({
  player: z.string().min(1).max(32),
  entityType: z.string().min(1).max(64),
  radius: z.number().int().min(1).max(1000).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  fromX: z.number().finite().optional(),
  fromZ: z.number().finite().optional(),
});

gameRouter.post('/:id/bring-entity', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { player, entityType, radius, limit, fromX, fromZ } = bringEntitySchema.parse(req.body);
    const { target } = await loadGameServerForPlugins(serviceId);
    const message = await bringEntitiesToPlayer(
      target,
      player,
      entityType,
      radius,
      limit,
      fromX,
      fromZ
    );
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: {
        bringEntity: {
          player,
          entityType,
          radius: radius ?? 200,
          limit: limit ?? 50,
          fromX,
          fromZ,
        },
      },
    });
    res.json({ success: true, message });
  } catch (err) {
    next(err);
  }
});

const giveSchema = z.object({
  player: z.string().min(1).max(32),
  item: z.string().min(1).max(255),
  count: z.number().int().min(1).max(64).default(1),
});

gameRouter.post('/:id/give', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { player, item, count } = giveSchema.parse(req.body);
    const { target } = await loadGameServerForPlugins(serviceId);
    const message = await rconCli(target, 'give', player, item, String(count));
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { give: { player, item, count } },
    });
    res.json({ success: true, message });
  } catch (err) {
    next(err);
  }
});

// --- Minecraft whitelist ---

gameRouter.get('/:id/whitelist', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { target } = await loadGameServerForPlugins(serviceId);
    const [players, enabled] = await Promise.all([
      listWhitelist(target),
      getWhitelistEnabled(target),
    ]);
    res.json({ players, enabled });
  } catch (err) {
    next(err);
  }
});

const whitelistAddSchema = z.object({ name: z.string().min(1).max(32) });

gameRouter.post('/:id/whitelist', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { name } = whitelistAddSchema.parse(req.body);
    const { target } = await loadGameServerForPlugins(serviceId);
    const message = await addWhitelist(target, name);
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { whitelistAdd: { name } },
    });
    res.json({ success: true, message });
  } catch (err) {
    next(err);
  }
});

gameRouter.delete('/:id/whitelist/:name', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const params = req.params as Record<string, string>;
    const { target } = await loadGameServerForPlugins(params.id);
    const message = await removeWhitelist(target, params.name);
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: params.id,
      details: { whitelistRemove: { name: params.name } },
    });
    res.json({ success: true, message });
  } catch (err) {
    next(err);
  }
});

const whitelistToggleSchema = z.object({ enabled: z.boolean() });

gameRouter.post('/:id/whitelist/toggle', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { enabled } = whitelistToggleSchema.parse(req.body);
    const { target } = await loadGameServerForPlugins(serviceId);
    await setWhitelistEnabled(target, enabled);
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { whitelistToggle: { enabled } },
    });
    res.json({ success: true, enabled });
  } catch (err) {
    next(err);
  }
});

// --- Bluemap reverse proxy ---

function warpsToMarkerSet(warps: Warp[], world: string) {
  const markers: Record<string, unknown> = {};
  for (const w of warps) {
    if (w.world !== world) continue;
    markers[`warp-${w.name}`] = {
      type: 'poi',
      label: w.name,
      position: { x: w.x, y: w.y, z: w.z },
      classes: [],
      'min-distance': 0,
      'max-distance': 1_000_000,
    };
  }
  return {
    label: 'EssentialsX Warps',
    toggleable: true,
    'default-hidden': false,
    sorting: 0,
    markers,
  };
}

async function proxyBluemap(
  req: import('express').Request,
  res: import('express').Response
): Promise<void> {
  const serviceId = (req.params as Record<string, string>).id;
  const service = await serviceRepository.findUnique({
    where: { id: serviceId },
    include: { server: { include: { provider: true } } },
  });
  if (!service || service.catalogSlug !== 'game-server' || !service.ipAddress) {
    res.status(404).send('Not Found');
    return;
  }
  const ip = service.ipAddress.includes('/') ? service.ipAddress.split('/')[0] : service.ipAddress;
  const prefix = `/api/services/${serviceId}/bluemap`;
  const subPath = req.originalUrl.startsWith(prefix)
    ? req.originalUrl.slice(prefix.length) || '/'
    : '/';
  const upstream = `http://${ip}:8100${subPath}`;

  const markersMatch = subPath.match(/^\/maps\/([^/]+)\/live\/markers\.json$/);

  try {
    const upstreamRes = await fetch(upstream, {
      method: req.method,
      headers: {
        accept: req.get('accept') || '*/*',
        'user-agent': 'orchestrator-bluemap-proxy',
        ...(req.get('range') ? { range: req.get('range') as string } : {}),
      },
    });

    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");

    if (markersMatch && upstreamRes.ok) {
      const world = decodeURIComponent(markersMatch[1]);
      const upstreamJson = (await upstreamRes.json().catch(() => ({}))) as Record<string, unknown>;
      try {
        const creds = service.server.provider.credentials as Record<string, unknown>;
        const target = { ip, jumpHost: creds.sshJumpHost ? String(creds.sshJumpHost) : undefined };
        const warps = await getCachedWarps(serviceId, target);
        if (warps.length > 0) {
          upstreamJson['warps'] = warpsToMarkerSet(warps, world);
        }
      } catch (err: any) {
        logger.warn(
          `[bluemap-markers] warp injection failed for ${serviceId}/${world}:`,
          err?.message || err
        );
      }
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      res.json(upstreamJson);
      return;
    }

    res.status(upstreamRes.status);
    const passHeaders = [
      'content-type',
      'content-length',
      'cache-control',
      'etag',
      'last-modified',
      'accept-ranges',
    ];
    for (const h of passHeaders) {
      const v = upstreamRes.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    if (upstreamRes.body) {
      const reader = upstreamRes.body.getReader();
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(value);
      }
    }
    res.end();
  } catch (err: any) {
    res.status(502).send(`Bluemap upstream error: ${err.message}`);
  }
}

const bluemapHandler: import('express').RequestHandler = async (req, res, next) => {
  try {
    await proxyBluemap(req, res);
  } catch (err) {
    next(err);
  }
};

gameRouter.get('/:id/bluemap', requireServiceAccess('MEMBER'), bluemapHandler);
gameRouter.get('/:id/bluemap/*splat', requireServiceAccess('MEMBER'), bluemapHandler);

// Uninstall a plugin jar by filename
gameRouter.delete(
  '/:id/plugins/:filename',
  requireServiceAccess('ADMIN'),
  async (req, res, next) => {
    try {
      const params = req.params as Record<string, string>;
      const { target } = await loadGameServerForPlugins(params.id);
      await uninstallPlugin(target, params.filename);
      await auditRequest(req, {
        action: 'SERVICE_UPDATED',
        resource: 'service',
        resourceId: params.id,
        details: { pluginUninstall: { filename: params.filename } },
      });
      res.json({ success: true });
    } catch (err) {
      next(err);
    }
  }
);
