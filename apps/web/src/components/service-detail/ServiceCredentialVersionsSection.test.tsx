import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ServiceCredentialVersionsSection } from './ServiceCredentialVersionsSection';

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
  { id: 'cv1', createdAt: '2026-09-01T08:00:00Z' },
  { id: 'cv2', createdAt: '2026-09-11T08:00:00Z' },
];

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ServiceCredentialVersionsSection serviceId="svc-1" />
    </QueryClientProvider>
  );
}

describe('ServiceCredentialVersionsSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.get.mockResolvedValue({ versions: VERSIONS });
    apiMock.post.mockResolvedValue({});
  });

  it('lists saved credential versions', async () => {
    renderSection();
    await waitFor(() =>
      expect(apiMock.get).toHaveBeenCalledWith('/services/svc-1/credentials/versions')
    );
    expect((await screen.findAllByRole('button', { name: 'Restore' })).length).toBe(2);
  });

  it('shows the empty state', async () => {
    apiMock.get.mockResolvedValue({ versions: [] });
    renderSection();
    expect(await screen.findByText('No saved credential versions')).toBeInTheDocument();
  });

  it('saves a new snapshot', async () => {
    renderSection();
    await screen.findAllByRole('button', { name: 'Restore' });
    fireEvent.click(screen.getByRole('button', { name: 'Save current' }));

    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/credentials/versions');
      expect(toastMock.success).toHaveBeenCalledWith('Credential snapshot saved');
    });
  });

  it('restores a version', async () => {
    renderSection();
    const restoreButtons = await screen.findAllByRole('button', { name: 'Restore' });
    fireEvent.click(restoreButtons[1]);

    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/credentials/versions/cv2/restore');
      expect(toastMock.success).toHaveBeenCalledWith('Credential version restored');
    });
  });
});
