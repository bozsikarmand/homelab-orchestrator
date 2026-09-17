// Service-catalog guards shared by the service detail page and panels.

export function isGameServerService(service: {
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

export function isMinecraftService(service: {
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

export function isApexService(service: { catalogSlug: string }): boolean {
  return service.catalogSlug === 'apex';
}

export function isAppService(service: { catalogSlug: string }): boolean {
  return service.catalogSlug === 'app';
}
