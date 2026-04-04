import crypto from 'crypto';

/**
 * Check if password has been seen in data breaches via Have I Been Pwned API.
 * Uses k-anonymity: only sends first 5 chars of SHA-1 hash, checks locally.
 * Returns breach count or 0 if clean. Returns -1 on API error (fail-open).
 */
export async function checkPwnedPassword(password: string): Promise<number> {
  try {
    const sha1 = crypto.createHash('sha1').update(password).digest('hex').toUpperCase();
    const prefix = sha1.substring(0, 5);
    const suffix = sha1.substring(5);

    const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { 'User-Agent': 'homelab-orchestrator' },
    });
    if (!res.ok) return -1;

    const text = await res.text();
    for (const line of text.split('\n')) {
      const [hash, count] = line.trim().split(':');
      if (hash === suffix) return parseInt(count, 10);
    }
    return 0;
  } catch {
    return -1; // Fail open — don't block registration if API is down
  }
}
