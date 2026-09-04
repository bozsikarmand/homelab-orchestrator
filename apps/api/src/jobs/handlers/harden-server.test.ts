import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * handleHardenServer builds its inventory with a single group named
 * "harden". If a playbook targets any other group, ansible skips every play,
 * exits 0, and the job is falsely reported as COMPLETED (this happened in
 * production with hosts: proxmox). These tests pin the two files together.
 */
const ANSIBLE_DIR = path.resolve(__dirname, '../../../../../infrastructure/ansible');

describe('harden playbooks vs handler inventory group', () => {
  it.each(['harden-proxmox.yaml', 'harden-ol9.yaml'])(
    '%s targets the handler inventory group (or all)',
    (file) => {
      const content = readFileSync(path.join(ANSIBLE_DIR, 'playbooks', file), 'utf-8');
      const hostsLine = content.split('\n').find((line) => /^\s+hosts:\s*\S+/.test(line));
      expect(hostsLine).toBeDefined();
      const group = hostsLine!.split(':')[1].trim();
      expect(['harden', 'all']).toContain(group);
    }
  );
});
