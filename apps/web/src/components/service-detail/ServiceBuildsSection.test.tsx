import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ServiceBuildsSection } from './ServiceBuildsSection';

const apiMock = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: apiMock }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));

const BUILDS = [
  {
    id: 'b1',
    commitSha: 'abcdef1234567890',
    branch: 'main',
    status: 'SUCCESS',
    logUrl: 'https://ci.example.com/1',
  },
  { id: 'b2', commitSha: 'fedcba0987654321', branch: '', status: 'FAILURE' },
  { id: 'b3', commitSha: '1111222233334444', status: 'RUNNING' },
  { id: 'b4', commitSha: '9999888877776666', status: 'PENDING' },
];

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ServiceBuildsSection serviceId="svc-1" />
    </QueryClientProvider>
  );
}

describe('ServiceBuildsSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.get.mockResolvedValue({ builds: BUILDS });
  });

  it('renders builds with short sha, branch and log link', async () => {
    renderSection();
    await waitFor(() => expect(apiMock.get).toHaveBeenCalledWith('/services/svc-1/builds'));

    expect(await screen.findByText('abcdef1')).toBeInTheDocument();
    expect(screen.getByText('main')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Logs' })).toHaveAttribute(
      'href',
      'https://ci.example.com/1'
    );
    // branch-less build shows no branch and no logs link
    expect(screen.getByText('fedcba0')).toBeInTheDocument();
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it('maps every build status to a badge', async () => {
    renderSection();
    for (const status of ['SUCCESS', 'FAILURE', 'RUNNING', 'PENDING']) {
      expect(await screen.findByText(status)).toBeInTheDocument();
    }
  });

  it('shows the empty state', async () => {
    apiMock.get.mockResolvedValue({ builds: [] });
    renderSection();
    expect(await screen.findByText('No build statuses yet')).toBeInTheDocument();
  });
});
