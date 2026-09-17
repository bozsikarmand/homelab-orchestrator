import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ServiceVersionsSection } from './ServiceVersionsSection';

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../../lib/toast', () => ({ useToast: () => toastMock }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));

const VERSIONS = [
  { id: 'v1', createdAt: '2026-09-01T10:00:00Z', config: { a: 1, b: 2 } },
  { id: 'v2', createdAt: '2026-09-10T12:00:00Z', config: {} },
];

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ServiceVersionsSection serviceId="svc-1" />
    </QueryClientProvider>
  );
}

describe('ServiceVersionsSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.get.mockResolvedValue({ versions: VERSIONS });
    apiMock.post.mockResolvedValue({});
  });

  it('lists versions with config key counts', async () => {
    renderSection();
    await waitFor(() => expect(apiMock.get).toHaveBeenCalledWith('/services/svc-1/versions'));
    expect((await screen.findAllByText(/keys/)).length).toBe(2);
    expect(screen.getByText('2 keys')).toBeInTheDocument();
    expect(screen.getByText('0 keys')).toBeInTheDocument();
  });

  it('shows the empty state', async () => {
    apiMock.get.mockResolvedValue({ versions: [] });
    renderSection();
    expect(await screen.findByText('serviceDetail.noVersions')).toBeInTheDocument();
  });

  it('saves a new version snapshot', async () => {
    renderSection();
    await screen.findByText('2 keys');
    fireEvent.click(screen.getByRole('button', { name: 'serviceDetail.saveVersion' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/versions');
      expect(toastMock.success).toHaveBeenCalledWith('serviceDetail.versionSaved');
    });
  });

  it('rolls back to a version', async () => {
    renderSection();
    const rollbackButtons = await screen.findAllByRole('button', {
      name: 'serviceDetail.rollback',
    });
    fireEvent.click(rollbackButtons[1]);

    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/rollback/v2');
      expect(toastMock.success).toHaveBeenCalledWith('serviceDetail.rollbackStarted');
    });
  });
});
