/**
 * Shared utilities for deploy engine.
 */

import type { ServiceDefinition } from '../catalog.js';

/**
 * Detect VM prefixes from service definition variables.
 * Variables named "{prefix}_ip_address" indicate multi-VM services.
 * Returns prefixes (e.g., ['db', 'web']) or empty array for single-VM.
 * When deployment_mode=single, returns empty (single-VM ephemeral key).
 */
export function getVmPrefixes(
  definition: ServiceDefinition,
  config?: Record<string, unknown>
): string[] {
  if (config?.deployment_mode === 'single') return [];

  const prefixes: string[] = [];
  for (const v of definition.variables ?? []) {
    const match = v.name.match(/^(.+)_ip_address$/);
    if (match) {
      prefixes.push(match[1]);
    }
  }
  return prefixes.length >= 2 ? prefixes : [];
}

/**
 * Infer gateway from IP address (first usable IP in subnet, typically .1).
 * e.g. "192.168.100.50/24" → "192.168.100.1", "10.0.1.25" → "10.0.1.1"
 */
export function inferGateway(ip: string): string {
  const bare = ip.split('/')[0];
  const parts = bare.split('.');
  if (parts.length === 4) {
    parts[3] = '1';
    return parts.join('.');
  }
  return '';
}

/** Default port for known service types. */
export function getServicePort(slug: string): number {
  const ports: Record<string, number> = {
    openbao: 8200,
    keycloak: 8080,
    prometheus: 9090,
    grafana: 3000,
    apex: 8080,
    mysql: 3306,
    redis: 6379,
    mongodb: 27017,
  };
  return ports[slug] || 80;
}
