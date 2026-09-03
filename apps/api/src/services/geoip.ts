/**
 * GeoIP refresh service.
 *
 * Mirrors what nexus/scripts/refresh-geoip-data.sh does, but runs inside
 * the homelab-api container (Node) instead of the dev shell. Used by the
 * weekly BullMQ scheduled job (refresh-geoip handler).
 *
 * Flow:
 *   1. Download GeoLite2-City-CSV.zip + .sha256 from MaxMind (Basic auth)
 *   2. Verify SHA-256
 *   3. Extract Blocks-IPv4 + Blocks-IPv6 + Locations-en (via `unzip`)
 *   4. Preprocess Blocks: prepend numeric (v4) / 32-char hex (v6) start/end
 *      range columns so SQL*Loader can populate the NOT NULL columns
 *   5. SCP CSVs + .ctl files to /tmp/geoip on the APEX DB VM
 *   6. TRUNCATE lib_geoip_* (sysdba) + sqlldr APPEND as CENTRAL
 *
 * Required env:
 *   MAXMIND_ACCOUNT_ID
 *   MAXMIND_LICENSE_KEY
 *
 * Optional env (defaults match the dev-machine script):
 *   GEOIP_BASTION    (root@192.168.1.156)
 *   GEOIP_DB_HOST    (192.168.100.150)
 *   GEOIP_DB_USER    (deploy)
 *   GEOIP_PDB        (FREEPDB1)
 *   GEOIP_WORKSPACE  (CENTRAL)
 */

import { serviceRepository } from '../repositories/service.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { createHash } from 'crypto';
import { mkdtemp, rm, writeFile, readFile, readdir } from 'fs/promises';
import { createReadStream, createWriteStream } from 'fs';
import { createInterface } from 'readline';
import { tmpdir } from 'os';
import { join } from 'path';
import { buildSshArgs, PROVIDER_KEY_PATH } from './deploy/ssh.js';
import { getSecretsManager } from './secrets-manager.js';
import { getConfigService } from './config.js';
import { readPlatformDockerSecret } from '../lib/docker-secrets.js';

const exec = promisify(execFile);

const BASTION = process.env.GEOIP_BASTION ?? 'root@192.168.1.156';
const DB_HOST = process.env.GEOIP_DB_HOST ?? '192.168.100.150';
const DB_USER = process.env.GEOIP_DB_USER ?? 'deploy';
const PDB = process.env.GEOIP_PDB ?? 'FREEPDB1';
const WORKSPACE = process.env.GEOIP_WORKSPACE ?? 'CENTRAL';

const MAXMIND_BASE = 'https://download.maxmind.com/geoip/databases/GeoLite2-City-CSV/download';
const REMOTE_TMP = '/tmp/geoip';

interface GeoipLogger {
  info: (s: string) => Promise<void> | void;
  warn?: (s: string) => Promise<void> | void;
}

const LOCATIONS_CTL = `LOAD DATA
CHARACTERSET UTF8
APPEND
INTO TABLE LIB_GEOIP_LOCATIONS
FIELDS TERMINATED BY ',' OPTIONALLY ENCLOSED BY '"' TRAILING NULLCOLS
(
  geoname_id             ,
  locale_code            ,
  continent_code         ,
  continent_name         ,
  country_iso_code       ,
  country_name           ,
  subdivision_1_iso_code ,
  subdivision_1_name     ,
  subdivision_2_iso_code ,
  subdivision_2_name     ,
  city_name              ,
  metro_code             ,
  time_zone              ,
  is_in_european_union
)
`;

const BLOCKS_V4_CTL = `LOAD DATA
CHARACTERSET UTF8
APPEND
INTO TABLE LIB_GEOIP_BLOCKS_V4
FIELDS TERMINATED BY ',' OPTIONALLY ENCLOSED BY '"' TRAILING NULLCOLS
(
  network                       ,
  start_ip                      ,
  end_ip                        ,
  geoname_id                    ,
  registered_country_geoname_id ,
  represented_country_geoname_id,
  is_anonymous_proxy            ,
  is_satellite_provider         ,
  postal_code                   ,
  latitude                      ,
  longitude                     ,
  accuracy_radius               ,
  is_anycast
)
`;

const BLOCKS_V6_CTL = BLOCKS_V4_CTL.replace('LIB_GEOIP_BLOCKS_V4', 'LIB_GEOIP_BLOCKS_V6');

export class GeoipService {
  async refresh(logger: GeoipLogger): Promise<void> {
    const creds = await this.resolveCredentials(logger);
    if (!creds) {
      await logger.info('No MaxMind credentials configured — skipping refresh');
      return;
    }
    const { accountId, licenseKey, source } = creds;
    await logger.info(`MaxMind credentials sourced from ${source}`);

    const work = await mkdtemp(join(tmpdir(), 'geoip-'));
    try {
      const zipPath = join(work, 'geolite2-city.zip');
      await logger.info('Downloading GeoLite2-City-CSV.zip + .sha256');
      await this.fetchAuthed(`${MAXMIND_BASE}?suffix=zip`, accountId, licenseKey, zipPath);
      const shaText = await this.fetchAuthedText(
        `${MAXMIND_BASE}?suffix=zip.sha256`,
        accountId,
        licenseKey
      );
      const expected = shaText.trim().split(/\s+/)[0];
      const actual = await this.sha256(zipPath);
      if (expected !== actual) {
        throw new Error(`SHA-256 mismatch (expected=${expected} actual=${actual})`);
      }
      await logger.info(`SHA-256 ok (${expected.slice(0, 16)}...)`);

      await logger.info('Extracting Blocks-IPv4 + Blocks-IPv6 + Locations-en');
      await exec(
        'unzip',
        [
          '-q',
          '-j',
          '-o',
          zipPath,
          '-d',
          work,
          '*/GeoLite2-City-Blocks-IPv4.csv',
          '*/GeoLite2-City-Blocks-IPv6.csv',
          '*/GeoLite2-City-Locations-en.csv',
        ],
        { maxBuffer: 256 * 1024 * 1024 }
      );

      const blocksV4Raw = join(work, 'GeoLite2-City-Blocks-IPv4.csv');
      const blocksV6Raw = join(work, 'GeoLite2-City-Blocks-IPv6.csv');
      const locations = join(work, 'GeoLite2-City-Locations-en.csv');
      const blocksV4 = join(work, 'blocks-ipv4-ranged.csv');
      const blocksV6 = join(work, 'blocks-ipv6-ranged.csv');

      const v4Rows = await this.preprocessV4(blocksV4Raw, blocksV4);
      await logger.info(`v4 preprocessed: ${v4Rows} rows`);
      const v6Rows = await this.preprocessV6(blocksV6Raw, blocksV6);
      await logger.info(`v6 preprocessed: ${v6Rows} rows`);

      await writeFile(join(work, 'locations.ctl'), LOCATIONS_CTL);
      await writeFile(join(work, 'blocks_v4.ctl'), BLOCKS_V4_CTL);
      await writeFile(join(work, 'blocks_v6.ctl'), BLOCKS_V6_CTL);

      const wsPassword = await this.readWorkspacePassword();
      await logger.info(`Workspace password resolved (${wsPassword.length} chars)`);

      const sshArgs = buildSshArgs(PROVIDER_KEY_PATH, BASTION, PROVIDER_KEY_PATH);
      const dbTarget = `${DB_USER}@${DB_HOST}`;

      await logger.info(`Uploading 6 files to ${dbTarget}:${REMOTE_TMP}`);
      // Wipe any leftovers from a previous failed run — files in there
      // would be oracle-owned (from the chown step) and scp wouldn't be
      // able to overwrite them as the deploy user.
      await exec('ssh', [
        ...sshArgs,
        dbTarget,
        `sudo rm -rf ${REMOTE_TMP} && sudo install -d -m 777 ${REMOTE_TMP}`,
      ]);
      await exec(
        'scp',
        [
          ...sshArgs,
          blocksV4,
          blocksV6,
          locations,
          join(work, 'blocks_v4.ctl'),
          join(work, 'blocks_v6.ctl'),
          join(work, 'locations.ctl'),
          `${dbTarget}:${REMOTE_TMP}/`,
        ],
        { maxBuffer: 1024 * 1024 * 1024 }
      );
      await exec('ssh', [
        ...sshArgs,
        dbTarget,
        `sudo chown oracle:oinstall ${REMOTE_TMP}/* && sudo chmod 644 ${REMOTE_TMP}/*`,
      ]);

      await logger.info('TRUNCATE LIB.lib_geoip_* (sysdba)');
      await this.runSysdba(sshArgs, dbTarget, [
        `alter session set container = ${PDB};`,
        'truncate table LIB.lib_geoip_blocks_v4;',
        'truncate table LIB.lib_geoip_blocks_v6;',
        'truncate table LIB.lib_geoip_locations;',
      ]);

      await logger.info('sqlldr → LIB_GEOIP_LOCATIONS');
      await this.runSqlldr(
        sshArgs,
        dbTarget,
        wsPassword,
        'locations.ctl',
        'GeoLite2-City-Locations-en.csv',
        'locations'
      );
      await logger.info('sqlldr → LIB_GEOIP_BLOCKS_V4');
      await this.runSqlldr(
        sshArgs,
        dbTarget,
        wsPassword,
        'blocks_v4.ctl',
        'blocks-ipv4-ranged.csv',
        'blocks_v4'
      );
      await logger.info('sqlldr → LIB_GEOIP_BLOCKS_V6');
      await this.runSqlldr(
        sshArgs,
        dbTarget,
        wsPassword,
        'blocks_v6.ctl',
        'blocks-ipv6-ranged.csv',
        'blocks_v6'
      );

      await exec('ssh', [...sshArgs, dbTarget, `sudo rm -rf ${REMOTE_TMP}`]).catch((err) =>
        logger.warn?.(`Cleanup failed: ${err.message ?? err}`)
      );

      await logger.info('GeoLite2-City refresh complete');
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Find MaxMind credentials. Preferred source is the OpenBao secret of
   * the deployed APEX service (`secret/services/apex/<service-id>` keys
   * `maxmind_account_id` + `maxmind_license_key`, populated by the
   * service-deploy form). Falls back to MAXMIND_* env vars when nothing
   * is in OpenBao yet — useful in dev and for the period before the
   * APEX deploy is updated to capture the values.
   */
  private async resolveCredentials(
    logger: GeoipLogger
  ): Promise<{ accountId: string; licenseKey: string; source: string } | null> {
    try {
      const apex = await serviceRepository.findFirst({
        where: { catalogSlug: 'apex' },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      if (apex) {
        const secretsMgr = await getSecretsManager();
        if (secretsMgr) {
          const secrets = await secretsMgr.readServiceSecrets('apex', apex.id);
          const a = secrets?.maxmind_account_id;
          const k = secrets?.maxmind_license_key;
          if (a && k) {
            return {
              accountId: String(a),
              licenseKey: String(k),
              source: `${secretsMgr.backend}(apex:${apex.id})`,
            };
          }
        }
      }
    } catch (err) {
      await logger.warn?.(
        `Secrets manager lookup failed, falling back to env: ${err instanceof Error ? err.message : err}`
      );
    }

    const configService = getConfigService();
    const cfgA = await configService.getConfig<string>('secrets.maxmindAccountId');
    const cfgK = await configService.getConfig<string>('secrets.maxmindLicenseKey');
    const envA = process.env.MAXMIND_ACCOUNT_ID;
    const envK = process.env.MAXMIND_LICENSE_KEY;
    const dockerA = readPlatformDockerSecret('MAXMIND_ACCOUNT_ID');
    const dockerK = readPlatformDockerSecret('MAXMIND_LICENSE_KEY');
    const accountId = cfgA || envA || dockerA;
    const licenseKey = cfgK || envK || dockerK;
    if (accountId && licenseKey) {
      let source = 'env';
      if (cfgK) source = 'system-config';
      else if (dockerK) source = 'docker-secret';
      return { accountId, licenseKey, source };
    }
    return null;
  }

  /**
   * Fetch a binary URL with HTTP Basic auth and write to a file.
   */
  private async fetchAuthed(url: string, user: string, pass: string, dst: string): Promise<void> {
    const res = await fetch(url, {
      headers: { Authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64') },
    });
    if (!res.ok) throw new Error(`GET ${url} → HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    await writeFile(dst, buf);
  }

  private async fetchAuthedText(url: string, user: string, pass: string): Promise<string> {
    const res = await fetch(url, {
      headers: { Authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64') },
    });
    if (!res.ok) throw new Error(`GET ${url} → HTTP ${res.status}`);
    return res.text();
  }

  private async sha256(filePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const h = createHash('sha256');
      const s = createReadStream(filePath);
      s.on('error', reject);
      s.on('data', (chunk) => h.update(chunk));
      s.on('end', () => resolve(h.digest('hex')));
    });
  }

  /**
   * Read CSV line-by-line, prepend numeric start_ip / end_ip.
   * Header in:  network,geoname_id,registered_country_geoname_id,...
   * Header out: network,start_ip,end_ip,geoname_id,...
   */
  private async preprocessV4(src: string, dst: string): Promise<number> {
    return this.preprocess(src, dst, (cidr) => {
      const [ip, prefix] = cidr.split('/');
      const oct = ip.split('.').map(Number);
      const start = oct[0] * 16777216 + oct[1] * 65536 + oct[2] * 256 + oct[3];
      const size = 2 ** (32 - Number(prefix));
      const end = start + size - 1;
      return [String(start), String(end)];
    });
  }

  private async preprocessV6(src: string, dst: string): Promise<number> {
    return this.preprocess(src, dst, (cidr) => {
      const [ip, prefix] = cidr.split('/');
      const startBig = ipv6ToBig(ip);
      const prefixN = Number(prefix);
      const hostBits = BigInt(128 - prefixN);
      const mask = (1n << hostBits) - 1n;
      const cap = (1n << 128n) - 1n;
      const start = startBig & (~mask & cap);
      const end = start | mask;
      return [start.toString(16).padStart(32, '0'), end.toString(16).padStart(32, '0')];
    });
  }

  private async preprocess(
    src: string,
    dst: string,
    rangeFn: (cidr: string) => [string, string]
  ): Promise<number> {
    const out = createWriteStream(dst);
    const rl = createInterface({ input: createReadStream(src), crlfDelay: Infinity });
    let written = 0;
    let isFirst = true;
    for await (const line of rl) {
      if (!line) continue;
      if (isFirst) {
        const cols = line.split(',');
        const [network, ...rest] = cols;
        out.write(`${network},start_ip,end_ip,${rest.join(',')}\n`);
        isFirst = false;
        written++;
        continue;
      }
      const comma = line.indexOf(',');
      const cidr = line.slice(0, comma);
      const tail = line.slice(comma);
      const [start, end] = rangeFn(cidr);
      out.write(`${cidr},${start},${end}${tail}\n`);
      written++;
    }
    out.end();
    await new Promise<void>((res, rej) => {
      out.on('finish', () => res());
      out.on('error', rej);
    });
    return written;
  }

  /**
   * Read the workspace password from any tf-workspaces tfvars JSON file.
   * Files live under /data/tf-workspaces/<orgId>/<svcId>/terraform.tfvars.json
   * inside the homelab-api container.
   */
  private async readWorkspacePassword(): Promise<string> {
    const root = '/data/tf-workspaces';
    const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isFile() && entry.name === 'terraform.tfvars.json') {
        const full = join((entry as any).parentPath ?? root, entry.name);
        const content = await readFile(full, 'utf-8');
        const parsed = JSON.parse(content) as Record<string, unknown>;
        const password = parsed.workspace_password;
        if (typeof password === 'string' && password) return password;
      }
    }
    throw new Error(`workspace_password not found under ${root}`);
  }

  /**
   * Run a SYSDBA SQL block on the DB VM. We base64 the SQL and decode
   * remotely so neither single quotes inside the SQL nor the outer
   * `bash -lc '...'` quoting can collide. Same trick the
   * scripts/set-maxmind-env.sh uses.
   */
  private async runSysdba(sshArgs: string[], target: string, statements: string[]): Promise<void> {
    const sql = statements.join('\n') + '\nexit;\n';
    const sqlB64 = Buffer.from(sql).toString('base64');
    const cmd =
      `sudo -u oracle bash -lc "source /etc/profile.d/oracle.sh && ` +
      `echo ${sqlB64} | base64 -d | sqlplus -s / as sysdba"`;
    await exec('ssh', [...sshArgs, target, cmd], { maxBuffer: 16 * 1024 * 1024 });
  }

  /**
   * Run sqlldr on the DB VM as the workspace user. The password may
   * contain shell metacharacters, so we pass it via env (base64-decoded
   * remotely) instead of inlining it into the connect string.
   */
  private async runSqlldr(
    sshArgs: string[],
    target: string,
    wsPassword: string,
    ctlFile: string,
    dataFile: string,
    label: string
  ): Promise<void> {
    const pwB64 = Buffer.from(wsPassword).toString('base64');
    const cmd =
      `sudo -u oracle bash -lc "source /etc/profile.d/oracle.sh && cd ${REMOTE_TMP} && ` +
      `WSPW=\\$(echo ${pwB64} | base64 -d) && ` +
      `sqlldr userid=${WORKSPACE}/\\$WSPW@localhost:1521/${PDB} ` +
      `control=${ctlFile} data=${dataFile} skip=1 ` +
      `log=${label}.log bad=${label}.bad direct=true ` +
      `silent=header,feedback,partitions,discards errors=200"`;
    await exec('ssh', [...sshArgs, target, cmd], { maxBuffer: 64 * 1024 * 1024 });
  }
}

/** Convert an IPv6 string (with optional :: shortcut) to BigInt. */
function ipv6ToBig(ip: string): bigint {
  let groups: string[];
  if (ip.includes('::')) {
    const [before, after] = ip.split('::');
    const beforeParts = before ? before.split(':') : [];
    const afterParts = after ? after.split(':') : [];
    const missing = 8 - beforeParts.length - afterParts.length;
    groups = [...beforeParts, ...new Array(missing).fill('0'), ...afterParts];
  } else {
    groups = ip.split(':');
  }
  return groups.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g || '0', 16)), 0n);
}
