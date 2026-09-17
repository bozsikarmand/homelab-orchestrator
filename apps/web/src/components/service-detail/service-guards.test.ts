import { describe, it, expect } from 'vitest';
import {
  isGameServerService,
  isMinecraftService,
  isApexService,
  isAppService,
} from './service-guards';

describe('service-guards', () => {
  describe('isGameServerService', () => {
    it('accepts game-server catalog services', () => {
      expect(isGameServerService({ catalogSlug: 'game-server' })).toBe(true);
    });

    it('accepts imported VMs configured for minecraft or a game type', () => {
      expect(
        isGameServerService({ catalogSlug: 'imported-vm', config: { service_type: 'minecraft' } })
      ).toBe(true);
      expect(
        isGameServerService({ catalogSlug: 'imported-vm', config: { game_type: 'valheim' } })
      ).toBe(true);
    });

    it('rejects imported VMs without game config and other services', () => {
      expect(isGameServerService({ catalogSlug: 'imported-vm', config: {} })).toBe(false);
      expect(isGameServerService({ catalogSlug: 'postgres', config: null })).toBe(false);
    });
  });

  describe('isMinecraftService', () => {
    it('accepts game-server with a minecraft-* game type', () => {
      expect(
        isMinecraftService({ catalogSlug: 'game-server', config: { game_type: 'minecraft-paper' } })
      ).toBe(true);
      expect(
        isMinecraftService({ catalogSlug: 'game-server', config: { game_type: 'valheim' } })
      ).toBe(false);
    });

    it('accepts imported VMs with a minecraft service type or minecraft-* game type', () => {
      expect(
        isMinecraftService({ catalogSlug: 'imported-vm', config: { service_type: 'minecraft' } })
      ).toBe(true);
      expect(
        isMinecraftService({ catalogSlug: 'imported-vm', config: { game_type: 'minecraft-forge' } })
      ).toBe(true);
      expect(
        isMinecraftService({ catalogSlug: 'imported-vm', config: { game_type: 'valheim' } })
      ).toBe(false);
    });
  });

  it('isApexService matches only the apex catalog slug', () => {
    expect(isApexService({ catalogSlug: 'apex' })).toBe(true);
    expect(isApexService({ catalogSlug: 'apex-apps' })).toBe(false);
  });

  it('isAppService matches only the app catalog slug', () => {
    expect(isAppService({ catalogSlug: 'app' })).toBe(true);
    expect(isAppService({ catalogSlug: 'application' })).toBe(false);
  });
});
