import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import MfaEnrollmentGate from './MfaEnrollmentGate';

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockLogout = vi.fn();

let mockCurrentOrg: { requireMfa?: boolean } | null = null;

vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    currentOrg: mockCurrentOrg,
    logout: mockLogout,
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
});
