import type { ProviderType } from '@prisma/client';
import type { InfraProvider, ProviderCredentials, ProviderFactory } from './types.js';
import { ProxmoxProvider } from './proxmox.js';
import { HetznerProvider } from './hetzner.js';
import { DigitalOceanProvider } from './digitalocean.js';
import { AWSProvider } from './aws.js';
import { BareMetalProvider } from './bare-metal.js';

// =============================================================================
// Provider Registry — factory for creating provider instances
// =============================================================================

const factories = new Map<ProviderType, ProviderFactory>();

// Register built-in providers
factories.set('PROXMOX', (creds) => new ProxmoxProvider(creds));
factories.set('HETZNER', (creds) => new HetznerProvider(creds));
factories.set('DIGITALOCEAN', (creds) => new DigitalOceanProvider(creds));
factories.set('AWS', (creds) => new AWSProvider(creds));
factories.set('BARE_METAL', (creds) => new BareMetalProvider(creds));

/**
 * Register a custom provider factory (for plugins)
 */
export function registerProvider(type: ProviderType, factory: ProviderFactory): void {
  factories.set(type, factory);
}

/**
 * Create a provider instance from its type and credentials.
 * Each call returns a NEW instance — callers are responsible for caching/cleanup.
 */
export function createProvider(type: ProviderType, credentials: ProviderCredentials): InfraProvider {
  const factory = factories.get(type);
  if (!factory) {
    throw new Error(`No provider registered for type: ${type}`);
  }
  return factory(credentials);
}

/**
 * Check whether a provider type is supported
 */
export function isProviderSupported(type: ProviderType): boolean {
  return factories.has(type);
}

/**
 * List all supported provider types
 */
export function listSupportedProviders(): ProviderType[] {
  return Array.from(factories.keys());
}
