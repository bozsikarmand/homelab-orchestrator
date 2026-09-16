import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';
import { checkPwnedPassword } from './password-check.js';

const hibpParts = (password: string) => {
  const sha1 = crypto.createHash('sha1').update(password).digest('hex').toUpperCase();
  return { prefix: sha1.substring(0, 5), suffix: sha1.substring(5) };
};

describe('checkPwnedPassword (HIBP k-anonymity)', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the breach count when the suffix is in the range', async () => {
    const { prefix, suffix } = hibpParts('password123');
    fetchMock.mockResolvedValue({
      ok: true,
      text: async () => `${suffix}:42\nFFFFF:1\n`,
    });

    const count = await checkPwnedPassword('password123');
    expect(count).toBe(42);
    expect(fetchMock).toHaveBeenCalledWith(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { 'User-Agent': 'homelab-orchestrator' },
    });
  });

  it('only sends the 5-char prefix, never the full hash', async () => {
    const { prefix, suffix } = hibpParts('hunter2-homelab');
    fetchMock.mockResolvedValue({ ok: true, text: async () => '' });

    await checkPwnedPassword('hunter2-homelab');
    const url = fetchMock.mock.calls[0][0] as string;
    expect(url.endsWith(prefix)).toBe(true);
    expect(url).not.toContain(suffix);
  });

  it('returns 0 when the suffix is absent from the range', async () => {
    fetchMock.mockResolvedValue({ ok: true, text: async () => 'AAAAA:10\nBBBBB:5\n' });
    expect(await checkPwnedPassword('unique-passphrase-xyz')).toBe(0);
  });

  it('ignores malformed lines without crashing', async () => {
    fetchMock.mockResolvedValue({ ok: true, text: async () => '\n:no-count\nCCCCC:7\n' });
    expect(await checkPwnedPassword('unique-passphrase-xyz')).toBe(0);
  });

  it('returns -1 when the API responds with an error (fail-open)', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503 });
    expect(await checkPwnedPassword('whatever-1')).toBe(-1);
  });

  it('returns -1 when the request fails (fail-open)', async () => {
    fetchMock.mockRejectedValue(new Error('network unreachable'));
    expect(await checkPwnedPassword('whatever-2')).toBe(-1);
  });
});
