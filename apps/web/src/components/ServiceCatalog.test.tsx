import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import ServiceCatalog from './ServiceCatalog';

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockSuccess = vi.fn();
const mockError = vi.fn();

vi.mock('../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
  },
}));

vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    currentOrg: { id: 'org-1', name: 'Test Org' },
  }),
}));

vi.mock('../lib/toast', () => ({
  useToast: () => ({
    success: mockSuccess,
    error: mockError,
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const defaults: Record<string, string> = {
        'common.noResults': 'No results',
        'common.deploy': 'Deploy',
        'common.name': 'Name',
        'marketplace.selectServer': 'Select server',
        'marketplace.ipAddress': 'IP address',
        'marketplace.advancedInfra': 'Advanced infrastructure',
        'marketplace.gateway': 'Gateway',
        'marketplace.vmIdLabel': 'VM ID',
        'marketplace.cores': 'cores',
        'marketplace.advanced': 'Advanced',
        'marketplace.deploymentStarted': 'Deployment started',
      };
      return defaults[key] || (options && (options.defaultValue as string)) || key;
    },
  }),
}));

function renderWithProviders(ui: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe('ServiceCatalog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGet.mockImplementation((path: string) => {
      if (path === '/catalog/infrastructure') {
        return Promise.resolve({
          catalog: {
            services: [
              {
                slug: 'nginx',
                name: 'NGINX',
                displayName: 'NGINX Proxy',
                description: 'Reverse proxy',
                version: '1.27',
                resources: { minCores: 1, minMemoryMB: 512, minDiskGB: 10 },
                variables: [],
              },
            ],
          },
        });
      }
      if (path === '/servers/org/org-1') {
        return Promise.resolve({
          servers: [
            {
              id: 'srv-1',
              name: 'host-1',
              ipAddress: '10.0.0.10',
              status: 'READY',
              providerId: 'pve-1',
            },
          ],
        });
      }
      if (path === '/services/org/org-1') {
        return Promise.resolve({ services: [] });
      }
      if (path === '/providers/org-1/pve-1/next-vmid') {
        return Promise.resolve({ vmId: 101 });
      }
      if (path === '/providers/org-1/pve-1/storage-pools') {
        return Promise.resolve({
          pools: [{ id: 'local-lvm', type: 'lvmthin', availableGB: 100, totalGB: 200 }],
        });
      }
      if (path === '/orgs/org-1/settings') {
        return Promise.resolve({});
      }
      return Promise.resolve({});
    });
  });

  it('renders the catalog title and search input', async () => {
    renderWithProviders(
      <ServiceCatalog
        catalogEndpoint="/catalog/infrastructure"
        queryKey={['catalog-infrastructure']}
        title="Infrastructure"
        searchPlaceholder="Search services"
        deployButtonText="Deploy"
        mode="infrastructure"
      />
    );
    expect(screen.getByText('Infrastructure')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Search services')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('NGINX Proxy')).toBeInTheDocument();
    });
  });

  it('filters services by search query', async () => {
    renderWithProviders(
      <ServiceCatalog
        catalogEndpoint="/catalog/infrastructure"
        queryKey={['catalog-infrastructure']}
        title="Infrastructure"
        searchPlaceholder="Search services"
        deployButtonText="Deploy"
        mode="infrastructure"
      />
    );
    await waitFor(() => {
      expect(screen.getByText('NGINX Proxy')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText('Search services'), {
      target: { value: 'missing' },
    });
    await waitFor(() => {
      expect(screen.getByText('No results')).toBeInTheDocument();
    });
  });

  it('opens the deploy modal when deploy is clicked', async () => {
    renderWithProviders(
      <ServiceCatalog
        catalogEndpoint="/catalog/infrastructure"
        queryKey={['catalog-infrastructure']}
        title="Infrastructure"
        searchPlaceholder="Search services"
        deployButtonText="Deploy"
        mode="infrastructure"
      />
    );
    await waitFor(() => {
      expect(screen.getByText('NGINX Proxy')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /deploy/i }));
    await waitFor(() => {
      expect(screen.getByText(/deploy nginx proxy/i)).toBeInTheDocument();
    });
  });
});
