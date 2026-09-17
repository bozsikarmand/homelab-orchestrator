import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import MfaEnrollmentGate from './MfaEnrollmentGate';

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockLogout = vi.fn();
const mockRefreshUser = vi.fn();

let mockCurrentOrg: { requireMfa?: boolean } | null = null;

vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    currentOrg: mockCurrentOrg,
    logout: mockLogout,
    refreshUser: mockRefreshUser,
  }),
}));

vi.mock('../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

function renderWithClient(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe('MfaEnrollmentGate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCurrentOrg = null;
  });

  it('renders children when the org does not require MFA', () => {
    mockCurrentOrg = { requireMfa: false };
    renderWithClient(
      <MfaEnrollmentGate>
        <div>app-content</div>
      </MfaEnrollmentGate>
    );
    expect(screen.getByText('app-content')).toBeTruthy();
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('renders children when MFA is required but a verified method exists', async () => {
    mockCurrentOrg = { requireMfa: true };
    mockGet.mockResolvedValue({ methods: [{ id: 'm1', type: 'TOTP', verified: true }] });
    renderWithClient(
      <MfaEnrollmentGate>
        <div>app-content</div>
      </MfaEnrollmentGate>
    );
    await waitFor(() => expect(screen.getByText('app-content')).toBeTruthy());
  });

  it('shows the enrollment wizard when MFA is required and no method exists', async () => {
    mockCurrentOrg = { requireMfa: true };
    mockGet.mockResolvedValue({ methods: [] });
    renderWithClient(
      <MfaEnrollmentGate>
        <div>app-content</div>
      </MfaEnrollmentGate>
    );
    await waitFor(() => expect(screen.getByText('mfaGate.title')).toBeTruthy());
    expect(screen.queryByText('app-content')).toBeNull();
    expect(screen.getByText('mfaGate.start')).toBeTruthy();
  });

  it('shows the loading spinner while methods load', () => {
    mockCurrentOrg = { requireMfa: true };
    mockGet.mockReturnValue(new Promise(() => {})); // never resolves
    const { container } = renderWithClient(
      <MfaEnrollmentGate>
        <div>app-content</div>
      </MfaEnrollmentGate>
    );
    expect(container.querySelector('.animate-spin')).toBeTruthy();
    expect(screen.queryByText('app-content')).toBeNull();
  });

  it('shows the enroll error when enrollment fails', async () => {
    mockCurrentOrg = { requireMfa: true };
    mockGet.mockResolvedValue({ methods: [] });
    mockPost.mockRejectedValue(new Error('boom'));
    renderWithClient(
      <MfaEnrollmentGate>
        <div>app-content</div>
      </MfaEnrollmentGate>
    );
    await waitFor(() => expect(screen.getByText('mfaGate.start')).toBeTruthy());
    fireEvent.click(screen.getByText('mfaGate.start'));
    await waitFor(() => expect(screen.getByText('mfaGate.enrollFailed')).toBeTruthy());
  });

  it('shows QR + secret after enroll and completes verification', async () => {
    mockCurrentOrg = { requireMfa: true };
    // after verify the gate refetches methods — the server now reports the
    // freshly verified method, so the children render
    mockGet
      .mockResolvedValueOnce({ methods: [] })
      .mockResolvedValue({ methods: [{ id: 'm1', type: 'TOTP', verified: true }] });
    mockPost
      .mockResolvedValueOnce({
        methodId: 'm1',
        secret: 'JBSWY3DPEHPK3PXP',
        qrCode: 'data:image/png;base64,x',
      })
      .mockResolvedValueOnce({});
    mockRefreshUser.mockResolvedValue(undefined);
    renderWithClient(
      <MfaEnrollmentGate>
        <div>app-content</div>
      </MfaEnrollmentGate>
    );
    await waitFor(() => expect(screen.getByText('mfaGate.start')).toBeTruthy());
    fireEvent.click(screen.getByText('mfaGate.start'));

    await waitFor(() => expect(screen.getByText('JBSWY3DPEHPK3PXP')).toBeTruthy());

    // verify stays disabled until 6 digits; non-digits are stripped
    const codeInput = screen.getByPlaceholderText('000000') as HTMLInputElement;
    const verifyButton = screen.getByText('auth.verify').closest('button') as HTMLButtonElement;
    expect(verifyButton.disabled).toBe(true);
    fireEvent.change(codeInput, { target: { value: '12a3456' } });
    expect(codeInput.value).toBe('123456');
    expect(verifyButton.disabled).toBe(false);

    fireEvent.click(verifyButton);
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/mfa/totp/verify', { methodId: 'm1', code: '123456' });
      expect(mockRefreshUser).toHaveBeenCalled();
    });
    await waitFor(() => expect(screen.getByText('app-content')).toBeTruthy());
  });

  it('shows the invalid-code error when verification fails', async () => {
    mockCurrentOrg = { requireMfa: true };
    mockGet.mockResolvedValue({ methods: [] });
    mockPost
      .mockResolvedValueOnce({ methodId: 'm1', secret: 'S', qrCode: 'data:image/png;base64,x' })
      .mockRejectedValueOnce(new Error('Invalid code'));
    renderWithClient(
      <MfaEnrollmentGate>
        <div>app-content</div>
      </MfaEnrollmentGate>
    );
    await waitFor(() => expect(screen.getByText('mfaGate.start')).toBeTruthy());
    fireEvent.click(screen.getByText('mfaGate.start'));
    await waitFor(() => expect(screen.getByPlaceholderText('000000')).toBeTruthy());

    fireEvent.change(screen.getByPlaceholderText('000000'), { target: { value: '000000' } });
    fireEvent.click(screen.getByText('auth.verify').closest('button') as Element);
    await waitFor(() => expect(screen.getByText('mfaGate.invalidCode')).toBeTruthy());
    expect(screen.queryByText('app-content')).toBeNull();
  });

  it('cancel returns to the start screen and clears state', async () => {
    mockCurrentOrg = { requireMfa: true };
    mockGet.mockResolvedValue({ methods: [] });
    mockPost.mockResolvedValueOnce({
      methodId: 'm1',
      secret: 'S',
      qrCode: 'data:image/png;base64,x',
    });
    renderWithClient(
      <MfaEnrollmentGate>
        <div>app-content</div>
      </MfaEnrollmentGate>
    );
    await waitFor(() => expect(screen.getByText('mfaGate.start')).toBeTruthy());
    fireEvent.click(screen.getByText('mfaGate.start'));
    await waitFor(() => expect(screen.getByPlaceholderText('000000')).toBeTruthy());

    fireEvent.click(screen.getByText('common.cancel'));
    await waitFor(() => expect(screen.getByText('mfaGate.start')).toBeTruthy());
    expect(screen.queryByPlaceholderText('000000')).toBeNull();
  });

  it('logout leaves the wizard', async () => {
    mockCurrentOrg = { requireMfa: true };
    mockGet.mockResolvedValue({ methods: [] });
    renderWithClient(
      <MfaEnrollmentGate>
        <div>app-content</div>
      </MfaEnrollmentGate>
    );
    await waitFor(() => expect(screen.getByText('mfaGate.start')).toBeTruthy());
    fireEvent.click(screen.getByText('mfaGate.logout'));
    expect(mockLogout).toHaveBeenCalledTimes(1);
  });
});
