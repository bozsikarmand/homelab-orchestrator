import { vi, describe, it, expect, afterEach } from 'vitest';

const mockExecFile = vi.hoisted(() => vi.fn());

vi.mock('child_process', () => ({
  execFile: mockExecFile,
}));

import { verifyImageSignature } from './image-verification.js';

describe('verifyImageSignature (F-P4-003)', () => {
  afterEach(() => {
    vi.clearAllMocks();
    delete process.env.COSIGN_VERIFY;
    delete process.env.COSIGN_CERTIFICATE_IDENTITY;
    delete process.env.COSIGN_CERTIFICATE_OIDC_ISSUER;
  });

  it('is a no-op when COSIGN_VERIFY is not enabled', async () => {
    await expect(verifyImageSignature({ imageRef: 'registry/image:tag' })).resolves.toBeUndefined();
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it('throws when verification is enabled but identity/issuer are missing', async () => {
    process.env.COSIGN_VERIFY = 'true';
    await expect(verifyImageSignature({ imageRef: 'registry/image:tag' })).rejects.toThrow(
      'COSIGN_CERTIFICATE_IDENTITY'
    );
  });

  it('invokes cosign verify when configured', async () => {
    process.env.COSIGN_VERIFY = 'true';
    process.env.COSIGN_CERTIFICATE_IDENTITY = 'identity@example.com';
    process.env.COSIGN_CERTIFICATE_OIDC_ISSUER = 'https://gitlab.com';

    mockExecFile.mockImplementation((_cmd, _args, _opts, cb: any) => {
      cb(null, { stdout: '', stderr: '' });
    });

    await verifyImageSignature({ imageRef: 'registry/image:tag' });

    expect(mockExecFile).toHaveBeenCalledWith(
      'cosign',
      expect.arrayContaining([
        'verify',
        '--certificate-identity',
        'identity@example.com',
        '--certificate-oidc-issuer',
        'https://gitlab.com',
        'registry/image:tag',
      ]),
      expect.anything(),
      expect.any(Function)
    );
  });
});
