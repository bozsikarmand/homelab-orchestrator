import { describe, it, expect } from 'vitest';
import { parseAppDirNames, buildGitSshCommand } from './git.js';

describe('parseAppDirNames', () => {
  it('parses f<appId> directory names into numeric IDs', () => {
    expect(parseAppDirNames(['f100', 'f101', 'f1450'])).toEqual([100, 101, 1450]);
  });

  it('ignores non-matching names', () => {
    expect(parseAppDirNames(['f100', 'README.md', '.git', 'fx100', 'f', '100', 'f100abc'])).toEqual(
      [100]
    );
  });

  it('returns an empty array when nothing matches', () => {
    expect(parseAppDirNames([])).toEqual([]);
    expect(parseAppDirNames(['docs', 'shared-components'])).toEqual([]);
  });
});

describe('buildGitSshCommand', () => {
  it('references the given key path with -i', () => {
    expect(buildGitSshCommand('/tmp/apex-git-key-abc/deploy_key')).toContain(
      '-i /tmp/apex-git-key-abc/deploy_key'
    );
  });

  it('disables strict host key checking and known_hosts persistence', () => {
    const cmd = buildGitSshCommand('/k');
    expect(cmd).toContain('-o StrictHostKeyChecking=no');
    expect(cmd).toContain('-o UserKnownHostsFile=/dev/null');
  });
});
