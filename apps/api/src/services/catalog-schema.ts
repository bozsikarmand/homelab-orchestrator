import { z } from 'zod';
import {
  validatePostDeployCommand,
  validatePostDeploySaveAs,
} from './deploy/post-deploy-validation.js';

/**
 * Zod schemas for service definition validation.
 *
 * These schemas validate both:
 * 1. Runtime: when loading service definitions from YAML
 * 2. Build-time: a CLI script can validate all service.yaml files during CI
 */

export const ServiceVariableSchema = z.object({
  name: z.string().min(1, 'Variable name is required'),
  type: z.enum([
    'string',
    'number',
    'boolean',
    'password',
    'select',
    'multiselect',
    'searchable-multiselect',
    'textarea',
  ]),
  default: z.any().optional(),
  required: z.boolean().optional().default(false),
  label: z.string().min(1, 'Variable label is required'),
  description: z.string().optional(),
  options: z
    .array(
      z.object({
        value: z.string(),
        label: z.string(),
      })
    )
    .optional(),
  source: z.enum(['spiget', 'modrinth']).optional(),
  targets: z
    .custom<Record<string, string>>(
      (val) =>
        typeof val === 'object' &&
        val !== null &&
        Object.values(val).every((v) => typeof v === 'string')
    )
    .optional(),
  generate: z.boolean().optional(),
  generateLength: z.number().int().min(1).max(128).optional(),
  showWhen: z
    .object({
      field: z.string(),
      value: z.union([
        z.string(),
        z.boolean(),
        z.number(),
        z.array(z.union([z.string(), z.boolean(), z.number()])),
      ]),
    })
    .optional(),
});

export const ServicePortSchema = z.object({
  port: z.number().int().min(1).max(65535),
  protocol: z.enum(['tcp', 'udp']),
  description: z.string(),
});

export const ServiceTierSchema = z.enum(['FREE', 'PRO', 'ENTERPRISE']);

export const ServiceDefinitionSchema = z.object({
  slug: z
    .string()
    .min(1)
    .regex(/^[a-z0-9-]+$/, {
      message: 'Slug must be lowercase alphanumeric with hyphens only',
    }),
  name: z.string().min(1),
  displayName: z.string().min(1),
  description: z.string().min(1),
  version: z.string().min(1),
  icon: z.string().min(1),
  category: z.string().min(1),
  providers: z
    .array(z.enum(['PROXMOX', 'HETZNER', 'DIGITALOCEAN', 'AWS', 'BARE_METAL']))
    .optional(),
  tier: ServiceTierSchema.optional(),
  docs: z
    .object({
      url: z.string().optional(),
      setup: z.string().optional(),
    })
    .optional(),
  resources: z.object({
    minCores: z.number().int().min(0),
    minMemoryMB: z.number().int().min(0),
    minDiskGB: z.number().int().min(0),
    recommendedCores: z.number().int().min(0).optional().default(0),
    recommendedMemoryMB: z.number().int().min(0).optional().default(0),
    recommendedDiskGB: z.number().int().min(0).optional().default(0),
  }),
  dependencies: z.array(z.string()).default([]),
  dependents: z.array(z.string()).default([]),
  ports: z.array(ServicePortSchema).default([]),
  skipCloudflareDns: z.boolean().optional(),
  skipTraefikRouter: z.boolean().optional(),
  variables: z.array(ServiceVariableSchema).default([]),
  terraform: z
    .object({
      module: z.string().min(1),
      injectOrchestratorUrl: z.boolean().optional(),
      variableMapping: z
        .custom<Record<string, string>>(
          (val) =>
            typeof val === 'object' &&
            val !== null &&
            Object.values(val).every((v) => typeof v === 'string')
        )
        .default({}),
      outputs: z
        .array(
          z.object({
            name: z.string(),
            label: z.string(),
          })
        )
        .default([]),
    })
    .optional(),
  postDeploy: z
    .array(
      z.discriminatedUnion('type', [
        z.object({
          type: z.literal('ssh'),
          command: z.string().superRefine((val, ctx) => {
            try {
              validatePostDeployCommand(val);
            } catch (err) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: err instanceof Error ? err.message : 'Invalid postDeploy command',
              });
            }
          }),
          saveAs: z.string().superRefine((val, ctx) => {
            try {
              validatePostDeploySaveAs(val);
            } catch (err) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: err instanceof Error ? err.message : 'Invalid postDeploy saveAs',
              });
            }
          }),
        }),
        z.object({
          type: z.literal('wait'),
          seconds: z.number().int().min(0),
          description: z.string().optional(),
        }),
        z.object({
          type: z.literal('http'),
          method: z.string(),
          url: z.string(),
          expectStatus: z.number().int().min(100).max(599).optional(),
        }),
      ])
    )
    .optional(),
  openbaoAgentTemplates: z
    .array(
      z.object({
        vmRole: z.enum(['db', 'web', 'proxy', 'app']),
        name: z.string(),
        field: z.string(),
        destination: z.string(),
        perms: z.string().optional(),
      })
    )
    .optional(),
  healthCheck: z
    .object({
      type: z.enum(['http', 'tcp']),
      path: z.string().optional(),
      port: z.number().int().min(1).max(65535),
      interval: z.number().int().min(1),
      timeout: z.number().int().min(1),
    })
    .optional(),
});

export const CatalogCategorySchema = z.object({
  slug: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
  order: z.number().int(),
});

export const CatalogSchema = z.object({
  version: z.string().min(1),
  categories: z.array(CatalogCategorySchema).default([]),
  services: z
    .array(
      z.object({
        slug: z.string().min(1),
        path: z.string().min(1),
        featured: z.boolean().default(false),
      })
    )
    .default([]),
});

/**
 * Validate a raw service definition object (from parsed YAML).
 * Returns the validated object or throws a ZodError with detailed messages.
 */
export function validateServiceDefinition(data: unknown): z.infer<typeof ServiceDefinitionSchema> {
  return ServiceDefinitionSchema.parse(data);
}

/**
 * Validate a raw catalog object (from parsed YAML).
 */
export function validateCatalog(data: unknown): z.infer<typeof CatalogSchema> {
  return CatalogSchema.parse(data);
}

/**
 * Validate a service definition, but return an error instead of throwing.
 * Useful for batch validation (CLI scripts).
 */
export function validateServiceDefinitionSafe(
  data: unknown
):
  | { success: true; data: z.infer<typeof ServiceDefinitionSchema> }
  | { success: false; errors: string[] } {
  const result = ServiceDefinitionSchema.safeParse(data);
  if (result.success) {
    return { success: true, data: result.data };
  }
  const errors = result.error.issues.map((e) => `${e.path.join('.')}: ${e.message}`);
  return { success: false, errors };
}

/**
 * Validate a catalog, but return an error instead of throwing.
 */
export function validateCatalogSafe(
  data: unknown
): { success: true; data: z.infer<typeof CatalogSchema> } | { success: false; errors: string[] } {
  const result = CatalogSchema.safeParse(data);
  if (result.success) {
    return { success: true, data: result.data };
  }
  const errors = result.error.issues.map((e) => `${e.path.join('.')}: ${e.message}`);
  return { success: false, errors };
}
