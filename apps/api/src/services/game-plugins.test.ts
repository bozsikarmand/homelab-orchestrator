import { vi, describe, it, expect } from 'vitest';

vi.mock('./deploy/ssh.js', () => ({
  buildSshArgs: vi.fn().mockReturnValue(['-i', '/tmp/key']),
}));

vi.stubGlobal(
  'fetch',
  vi.fn().mockResolvedValue({
    ok: true,
    json: vi.fn().mockResolvedValue({ id: 123, name: 'TestPlugin' }),
  })
);

vi.mock('child_process', () => ({
  execFile: vi.fn((_cmd, args, _opts, cb) => {
    if (cb) cb(null, { stdout: args.join(' '), stderr: '' });
  }),
}));

import { installPlugin } from './game-plugins.js';
import { execFile } from 'child_process';

const mockExecFile = execFile as unknown as ReturnType<typeof vi.fn>;

describe('installPlugin security', () => {
  it('includes jar magic check in the remote command', async () => {
    await installPlugin({ ip: '10.0.0.1' }, 'spiget', '123');
    const lastCall = mockExecFile.mock.calls[mockExecFile.mock.calls.length - 1];
    const command = lastCall[1].join(' ');
    expect(command).toContain('504b0304');
    expect(command).toContain('curl -fsSL');
  });

  it('includes sha256 verification when a checksum is supplied', async () => {
    const sha256 = 'a'.repeat(64);
    await installPlugin({ ip: '10.0.0.1' }, 'spiget', '123', { sha256 });
    const lastCall = mockExecFile.mock.calls[mockExecFile.mock.calls.length - 1];
    const command = lastCall[1].join(' ');
    expect(command).toContain(sha256);
    expect(command).toContain('sha256sum -c');
  });
});
