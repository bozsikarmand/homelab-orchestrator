import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ServiceDependenciesSection } from './ServiceDependenciesSection';

const apiMock = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../../lib/toast', () => ({ useToast: () => toastMock }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));

function primeApi(service: unknown, services: unknown[]) {
  apiMock.get.mockImplementation((endpoint: string) => {
    if (endpoint === '/services/svc-1') return Promise.resolve({ service });
    if (endpoint === '/services/org/org-1') return Promise.resolve({ services });
    return Promise.reject(new Error(`unexpected GET ${endpoint}`));
  });
}

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ServiceDependenciesSection serviceId="svc-1" orgId="org-1" />
    </QueryClientProvider>
  );
}

describe('ServiceDependenciesSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.patch.mockResolvedValue({});
    primeApi({ id: 'svc-1', dependsOn: ['svc-2'] }, [
      { id: 'svc-1', name: 'self' },
      { id: 'svc-2', name: 'db' },
      { id: 'svc-3', name: 'cache' },
    ]);
  });

  it('lists the other services with the saved selection pre-checked', async () => {
    renderSection();
    await waitFor(() => expect(apiMock.get).toHaveBeenCalledWith('/services/org/org-1'));

    const db = (await screen.findByLabelText('db')) as HTMLInputElement;
    const cache = screen.getByLabelText('cache') as HTMLInputElement;
    expect(screen.queryByLabelText('self')).toBeNull(); // self is excluded
    // saved dependsOn (['svc-2']) is pre-checked once the query resolves
    await waitFor(() => expect(db.checked).toBe(true));
    expect(cache.checked).toBe(false);
  });

  it('saves the edited dependencies', async () => {
    renderSection();
    await screen.findByLabelText('db');

    fireEvent.click(screen.getByLabelText('cache')); // check → add
    fireEvent.click(screen.getByLabelText('db')); // uncheck → remove
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith('/services/svc-1/dependencies', {
        dependsOn: ['svc-3'],
      });
      expect(toastMock.success).toHaveBeenCalledWith('Dependencies saved');
    });
  });

  it('shows the empty state when no other services exist', async () => {
    primeApi({ id: 'svc-1', dependsOn: [] }, [{ id: 'svc-1', name: 'self' }]);
    renderSection();
    expect(await screen.findByText('No other services available')).toBeInTheDocument();
  });
});
