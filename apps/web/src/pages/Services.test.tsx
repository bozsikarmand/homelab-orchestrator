import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import Services from './Services';

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockDel = vi.fn();

vi.mock('../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    del: (...args: unknown[]) => mockDel(...args),
  },
}));

vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    currentOrg: { id: 'org-1', name: 'Test Org' },
  }),
}));

vi.mock('../lib/toast', () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const defaults: Record<string, string> = {
        'services.title': 'Services',
        'services.dependencies': 'Dependencies',
        'services.deployChain': 'Deploy chain',
        'services.details': 'Details',
        'services.admin': 'Admin',
        'services.noServices': 'No services yet',
        'services.tags': 'Tags',
        'services.selected': 'selected',
        'services.selectAll': 'Select all',
        'common.deploy': 'Deploy',
        'common.start': 'Start',
        'common.stop': 'Stop',
        'common.restart': 'Restart',
        'common.destroy': 'Destroy',
        'common.view': 'View',
        'common.all': 'All',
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

describe('Services page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGet.mockImplementation((path: string) => {
      if (path === '/orgs/org-1/settings') {
        return Promise.resolve({ domain: 'example.com' });
      }
      if (path === '/services/org/org-1') {
        return Promise.resolve({
          services: [
            {
              id: 'svc-1',
              name: 'nginx',
              catalogSlug: 'nginx',
              status: 'RUNNING',
              ipAddress: '10.0.0.10',
              tags: ['proxy'],
            },
            {
              id: 'svc-2',
              name: 'postgres',
              catalogSlug: 'postgres',
              status: 'STOPPED',
              tags: ['db'],
            },
          ],
        });
      }
      if (path === '/services/org/org-1/graph') {
        return Promise.resolve({ nodes: [], edges: [], order: null, cycle: false });
      }
      return Promise.resolve({});
    });
  });

  it('renders services and tag filters', async () => {
    renderWithProviders(<Services />);
    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'nginx' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'postgres' })).toBeInTheDocument();
    });
    expect(screen.getAllByRole('button', { name: /proxy/i }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByRole('button', { name: /db/i }).length).toBeGreaterThanOrEqual(1);
  });

  it('filters services by tag', async () => {
    renderWithProviders(<Services />);
    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'nginx' })).toBeInTheDocument();
    });
    const tagButtons = screen.getAllByRole('button', { name: /proxy/i });
    fireEvent.click(tagButtons[0]);
    await waitFor(() => {
      expect(screen.queryByRole('link', { name: 'postgres' })).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'nginx' })).toBeInTheDocument();
    });
  });

  it('shows bulk action toolbar when a service is selected', async () => {
    renderWithProviders(<Services />);
    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'nginx' })).toBeInTheDocument();
    });
    const checkboxes = screen.getAllByRole('checkbox');
    fireEvent.click(checkboxes[1]); // first data row checkbox
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /start/i }).length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByRole('button', { name: /destroy/i }).length).toBeGreaterThanOrEqual(1);
    });
  });

  it('renders admin links from the org domain and custom hostnames', async () => {
    mockGet.mockImplementation((path: string) => {
      if (path === '/orgs/org-1/settings') return Promise.resolve({ domain: 'example.com' });
      if (path === '/services/org/org-1') {
        return Promise.resolve({
          services: [
            { id: 'svc-1', name: 'nginx', catalogSlug: 'nginx', status: 'RUNNING', tags: [] },
            {
              id: 'svc-2',
              name: 'auth',
              catalogSlug: 'keycloak',
              status: 'RUNNING',
              tags: [],
              config: { hostname: 'sso' },
            },
            {
              id: 'svc-3',
              name: 'stopped',
              catalogSlug: 'grafana',
              status: 'STOPPED',
              tags: [],
            },
          ],
        });
      }
      if (path.includes('/graph')) return Promise.resolve({ nodes: [], edges: [] });
      return Promise.resolve({});
    });
    renderWithProviders(<Services />);

    // slug-based URL for plain services, custom hostname expansion
    await screen.findByRole('link', { name: 'nginx' });
    const adminLinks = screen.getAllByRole('link', { name: 'Admin' });
    expect(adminLinks[0]).toHaveAttribute('href', 'https://nginx.example.com');
    expect(adminLinks[1]).toHaveAttribute('href', 'https://sso.example.com');
    // stopped services get no admin link
    expect(adminLinks).toHaveLength(2);
  });

  it('shows the empty state without services', async () => {
    mockGet.mockImplementation((path: string) => {
      if (path === '/orgs/org-1/settings') return Promise.resolve({});
      if (path === '/services/org/org-1') return Promise.resolve({ services: [] });
      return Promise.resolve({});
    });
    renderWithProviders(<Services />);
    expect(await screen.findByText('No services yet')).toBeInTheDocument();
  });

  it('deploys the dependency chain from the graph', async () => {
    mockGet.mockImplementation((path: string) => {
      if (path === '/orgs/org-1/settings') return Promise.resolve({});
      if (path === '/services/org/org-1') {
        return Promise.resolve({
          services: [
            { id: 'svc-1', name: 'nginx', catalogSlug: 'nginx', status: 'RUNNING', tags: [] },
          ],
        });
      }
      if (path.includes('/graph')) {
        return Promise.resolve({
          nodes: [{ id: 'svc-1', name: 'nginx' }],
          edges: [],
          order: ['svc-1'],
          cycle: false,
        });
      }
      return Promise.resolve({});
    });
    mockPost.mockResolvedValue({ jobIds: ['job-1'] });
    renderWithProviders(<Services />);

    fireEvent.click(await screen.findByRole('button', { name: 'Deploy chain' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/services/org/org-1/deploy-chain'));
  });

  it('shows the dependency graph with startup order and cycle warnings', async () => {
    mockGet.mockImplementation((path: string) => {
      if (path === '/orgs/org-1/settings') return Promise.resolve({});
      if (path === '/services/org/org-1') {
        return Promise.resolve({
          services: [
            { id: 'svc-1', name: 'nginx', catalogSlug: 'nginx', status: 'RUNNING', tags: [] },
          ],
        });
      }
      if (path.includes('/graph')) {
        return Promise.resolve({
          nodes: [
            { id: 'svc-1', name: 'nginx' },
            { id: 'svc-2', name: 'db' },
          ],
          edges: [{ from: 'svc-2', to: 'svc-1' }],
          order: ['svc-2', 'svc-1'],
          cycle: true,
        });
      }
      return Promise.resolve({});
    });
    renderWithProviders(<Services />);
    await screen.findByRole('link', { name: 'nginx' });

    fireEvent.click(screen.getByRole('button', { name: 'Dependencies' }));
    expect(await screen.findByText('services.dependencyCycle')).toBeInTheDocument();
    expect(screen.getByText(/services.startupOrder/)).toBeInTheDocument();
  });
});
