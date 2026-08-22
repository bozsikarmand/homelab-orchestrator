import { OpenBaoClient } from './openbao.js';
import { getOpenBaoClient } from './openbao-factory.js';

/**
 * Dynamic credential returned by the Database Secret Engine.
 */
export interface DynamicCredential {
  username: string;
  password: string;
  leaseId: string;
  leaseDuration: number;
}

/**
 * Oracle-specific SQL templates for dynamic credential creation/revocation.
 */
export const ORACLE_SQL = {
  createAdmin: [
    'CREATE USER "{{name}}" IDENTIFIED BY "{{password}}"',
    'GRANT CONNECT, RESOURCE, DBA TO "{{name}}"',
  ],
  createApp: [
    'CREATE USER "{{name}}" IDENTIFIED BY "{{password}}"',
    'GRANT CONNECT, RESOURCE TO "{{name}}"',
    'ALTER USER "{{name}}" QUOTA UNLIMITED ON USERS',
  ],
  createReadonly: [
    'CREATE USER "{{name}}" IDENTIFIED BY "{{password}}"',
    'GRANT CONNECT TO "{{name}}"',
    'GRANT SELECT ANY TABLE TO "{{name}}"',
  ],
  createOrds: [
    'CREATE USER "{{name}}" IDENTIFIED BY "{{password}}"',
    'GRANT CONNECT, RESOURCE TO "{{name}}"',
    'GRANT CREATE SESSION, ALTER SESSION TO "{{name}}"',
  ],
  revoke: ['DROP USER "{{name}}" CASCADE'],
} as const;

/**
 * PostgreSQL-specific SQL templates.
 */
export const POSTGRESQL_SQL = {
  createApp: [
    `CREATE ROLE "{{name}}" WITH LOGIN PASSWORD '{{password}}' VALID UNTIL '{{expiration}}'`,
    'GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO "{{name}}"',
    'GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO "{{name}}"',
  ],
  createReadonly: [
    `CREATE ROLE "{{name}}" WITH LOGIN PASSWORD '{{password}}' VALID UNTIL '{{expiration}}'`,
    'GRANT SELECT ON ALL TABLES IN SCHEMA public TO "{{name}}"',
  ],
  revoke: [
    'REASSIGN OWNED BY "{{name}}" TO "{{owner}}"',
    'DROP OWNED BY "{{name}}"',
    'DROP ROLE IF EXISTS "{{name}}"',
  ],
} as const;

/**
 * Service for managing the OpenBao Database Secret Engine.
 * Handles dynamic credential generation for Oracle and PostgreSQL databases.
 */
export class OpenBaoDatabaseService {
  constructor(private bao: OpenBaoClient) {}

  // --- Database connection registration ---

  async registerConnection(params: {
    name: string;
    plugin: 'oracle-database-plugin' | 'postgresql-database-plugin';
    connectionUrl: string;
    allowedRoles: string[];
    username: string;
    password: string;
  }): Promise<void> {
    await this.bao.request(`database/config/${params.name}`, {
      method: 'POST',
      body: {
        plugin_name: params.plugin,
        connection_url: params.connectionUrl,
        allowed_roles: params.allowedRoles,
        username: params.username,
        password: params.password,
        max_open_connections: 4,
      },
    });
  }

  async deleteConnection(name: string): Promise<void> {
    await this.bao.request(`database/config/${name}`, { method: 'DELETE' });
  }

  // --- Role management ---

  async createRole(params: {
    name: string;
    dbName: string;
    creationStatements: readonly string[];
    revocationStatements?: readonly string[];
    defaultTtl?: string;
    maxTtl?: string;
  }): Promise<void> {
    await this.bao.request(`database/roles/${params.name}`, {
      method: 'POST',
      body: {
        db_name: params.dbName,
        creation_statements: params.creationStatements,
        revocation_statements: params.revocationStatements,
        default_ttl: params.defaultTtl ?? '1h',
        max_ttl: params.maxTtl ?? '24h',
      },
    });
  }

  async deleteRole(name: string): Promise<void> {
    await this.bao.request(`database/roles/${name}`, { method: 'DELETE' });
  }

  // --- Dynamic credentials ---

  async getCredentials(roleName: string): Promise<DynamicCredential> {
    const res = await this.bao.request<{
      data: { username: string; password: string };
      lease_id: string;
      lease_duration: number;
    }>(`database/creds/${roleName}`);

    return {
      username: res.data.username,
      password: res.data.password,
      leaseId: res.lease_id,
      leaseDuration: res.lease_duration,
    };
  }

  // --- Root credential rotation ---

  async rotateRootCredentials(connectionName: string): Promise<void> {
    await this.bao.request(`database/rotate-root/${connectionName}`, { method: 'POST' });
  }

  // --- Lease management ---

  async revokeLease(leaseId: string): Promise<void> {
    await this.bao.request('sys/leases/revoke', {
      method: 'PUT',
      body: { lease_id: leaseId },
    });
  }

  // --- Convenience: register a full Oracle DB service ---

  async registerOracleDb(params: {
    serviceId: string;
    host: string;
    port: number;
    serviceName: string;
    sysPassword: string;
  }): Promise<void> {
    const connName = `svc-${params.serviceId}-oracle`;
    const prefix = `${params.serviceId}`;

    await this.registerConnection({
      name: connName,
      plugin: 'oracle-database-plugin',
      connectionUrl: `{{username}}/{{password}}@${params.host}:${params.port}/${params.serviceName}`,
      allowedRoles: [`${prefix}-admin`, `${prefix}-app`, `${prefix}-readonly`, `${prefix}-ords`],
      username: 'SYS',
      password: params.sysPassword,
    });

    await this.createRole({
      name: `${prefix}-admin`,
      dbName: connName,
      creationStatements: ORACLE_SQL.createAdmin,
      revocationStatements: ORACLE_SQL.revoke,
      defaultTtl: '1h',
      maxTtl: '24h',
    });
    await this.createRole({
      name: `${prefix}-app`,
      dbName: connName,
      creationStatements: ORACLE_SQL.createApp,
      revocationStatements: ORACLE_SQL.revoke,
      defaultTtl: '4h',
      maxTtl: '24h',
    });
    await this.createRole({
      name: `${prefix}-readonly`,
      dbName: connName,
      creationStatements: ORACLE_SQL.createReadonly,
      revocationStatements: ORACLE_SQL.revoke,
      defaultTtl: '1h',
      maxTtl: '8h',
    });
    await this.createRole({
      name: `${prefix}-ords`,
      dbName: connName,
      creationStatements: ORACLE_SQL.createOrds,
      revocationStatements: ORACLE_SQL.revoke,
      defaultTtl: '8h',
      maxTtl: '24h',
    });
  }

  async registerPostgresDb(params: {
    serviceId: string;
    host: string;
    port: number;
    database: string;
    username: string;
    password: string;
  }): Promise<void> {
    const connName = `svc-${params.serviceId}-postgres`;
    const prefix = `${params.serviceId}`;

    await this.registerConnection({
      name: connName,
      plugin: 'postgresql-database-plugin',
      connectionUrl: `postgresql://{{username}}:{{password}}@${params.host}:${params.port}/${params.database}`,
      allowedRoles: [`${prefix}-app`, `${prefix}-readonly`],
      username: params.username,
      password: params.password,
    });

    await this.createRole({
      name: `${prefix}-app`,
      dbName: connName,
      creationStatements: POSTGRESQL_SQL.createApp,
      revocationStatements: POSTGRESQL_SQL.revoke,
      defaultTtl: '1h',
      maxTtl: '24h',
    });
    await this.createRole({
      name: `${prefix}-readonly`,
      dbName: connName,
      creationStatements: POSTGRESQL_SQL.createReadonly,
      revocationStatements: POSTGRESQL_SQL.revoke,
      defaultTtl: '1h',
      maxTtl: '8h',
    });
  }

  /**
   * Remove all Database Engine registrations for a service.
   */
  async unregisterService(serviceId: string): Promise<void> {
    const prefix = serviceId;
    for (const suffix of ['admin', 'app', 'readonly', 'ords']) {
      try {
        await this.deleteRole(`${prefix}-${suffix}`);
      } catch {
        /* ignore */
      }
    }
    try {
      await this.deleteConnection(`svc-${serviceId}-oracle`);
    } catch {
      /* ignore */
    }
    try {
      await this.deleteConnection(`svc-${serviceId}-postgres`);
    } catch {
      /* ignore */
    }
  }
}

/**
 * Get Database Service from auto-detected or configured OpenBao.
 */
export async function getOpenBaoDatabaseService(): Promise<OpenBaoDatabaseService | null> {
  const client = await getOpenBaoClient();
  if (!client) return null;
  return new OpenBaoDatabaseService(client);
}
