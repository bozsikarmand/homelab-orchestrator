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
});
