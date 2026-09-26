import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApexLogsPanel } from './ApexLogsPanel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const apiMock = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const ENTRIES = [
  {
    id: '1',
    source: 'oracle-alert',
    level: 'ERROR',
    message: 'ORA-01653',
    loggedAt: '2026-09-15T03:00:00Z',
  },
  {
    id: '2',
    source: 'tomcat',
    level: 'INFO',
    message: 'deploy ok',
    loggedAt: '2026-09-15T03:01:00Z',
  },
];

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ApexLogsPanel serviceId="svc-apex" />
    </QueryClientProvider>
  );
}

describe('ApexLogsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.get.mockImplementation((endpoint: string) => {
      if (endpoint.includes('/apex/logs/live')) return Promise.resolve({ lines: ['live-1'] });
      if (endpoint.includes('/apex/logs?')) return Promise.resolve({ logs: ENTRIES });
      return Promise.reject(new Error(`unexpected ${endpoint}`));
    });
  });

  it('fetches the aggregated view with defaults (limit only)', async () => {
    renderPanel();
    await screen.findByText('ORA-01653');
    expect(apiMock.get).toHaveBeenCalledWith('/services/svc-apex/apex/logs?limit=200');
  });

  it('adds source and level filters when selected', async () => {
    renderPanel();
    await screen.findByText('ORA-01653');

    const [sourceSelect, levelSelect] = screen.getAllByRole('combobox');
    fireEvent.change(sourceSelect, { target: { value: 'oracle-alert' } });
    await waitFor(() =>
      expect(apiMock.get).toHaveBeenCalledWith(
        '/services/svc-apex/apex/logs?source=oracle-alert&limit=200'
      )
    );

    fireEvent.change(levelSelect, { target: { value: 'ERROR' } });
    await waitFor(() =>
      expect(apiMock.get).toHaveBeenCalledWith(
        '/services/svc-apex/apex/logs?source=oracle-alert&level=ERROR&limit=200'
      )
    );
  });

  it('renders level badges with their colour mapping', async () => {
    // 'ERROR'/'INFO' also appear as filter options — scope to the badge classes
    const { container } = renderPanel();
    await screen.findByText('ORA-01653');
    expect(container.querySelector('.bg-red-100')).toHaveTextContent('ERROR');
    expect(container.querySelector('.bg-accent-100')).toHaveTextContent('INFO');
  });

  it('switches to the live tail and stops querying the aggregated view', async () => {
    renderPanel();
    await screen.findByText('ORA-01653');
    const aggregatedCalls = apiMock.get.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: 'apex.logs.live' }));
    expect(await screen.findByText('live-1')).toBeInTheDocument();
    expect(apiMock.get).toHaveBeenCalledWith(
      '/services/svc-apex/apex/logs/live?source=tomcat&lines=100'
    );
    expect(apiMock.get.mock.calls.length).toBe(aggregatedCalls + 1);

    const liveSelect = screen.getByRole('combobox');
    fireEvent.change(liveSelect, { target: { value: 'oracle-alert' } });
    await waitFor(() =>
      expect(apiMock.get).toHaveBeenCalledWith(
        '/services/svc-apex/apex/logs/live?source=oracle-alert&lines=100'
      )
    );
  });
});
