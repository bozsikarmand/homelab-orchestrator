import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ServiceLogsPanel } from './ServiceLogsPanel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const apiMock = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: apiMock }));

async function readyTargetSelect() {
  const select = (await screen.findAllByRole('combobox'))[0];
  await waitFor(() => expect(select.querySelectorAll('option')).toHaveLength(3));
  return select;
}

const TARGETS = [
  { source: 'docker', name: 'app' },
  { source: 'journald', name: 'nginx.service' },
];

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ServiceLogsPanel serviceId="svc-1" />
    </QueryClientProvider>
  );
}

describe('ServiceLogsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.get.mockImplementation((endpoint: string) => {
      if (endpoint.includes('/logs/targets')) return Promise.resolve({ targets: TARGETS });
      if (endpoint.includes('/logs?')) return Promise.resolve({ lines: ['line-1', 'line-2'] });
      return Promise.reject(new Error(`unexpected ${endpoint}`));
    });
  });

  it('lists the available log targets without fetching logs yet', async () => {
    renderPanel();

    const select = await readyTargetSelect();
    expect(select.querySelector('option[value="docker:app"]')).toBeInTheDocument();
    expect(select.querySelector('option[value="journald:nginx.service"]')).toBeInTheDocument();

    // logs endpoint untouched until a target is chosen
    expect(apiMock.get.mock.calls.every((c) => c[0].includes('/targets'))).toBe(true);
  });

  it('fetches logs for the selected target and line count', async () => {
    renderPanel();
    const select = await readyTargetSelect();

    fireEvent.change(select, { target: { value: 'docker:app' } });
    await waitFor(() =>
      expect(apiMock.get).toHaveBeenCalledWith(
        '/services/svc-1/logs?source=docker&target=app&lines=200'
      )
    );
    const pre = await screen.findByText(/line-1/);
    expect(pre.tagName).toBe('PRE');
    expect(pre.textContent).toBe('line-1\nline-2');

    // switch the line count → refetch with the new limit
    fireEvent.change(screen.getByDisplayValue('200'), { target: { value: '100' } });
    await waitFor(() =>
      expect(apiMock.get).toHaveBeenCalledWith(
        '/services/svc-1/logs?source=docker&target=app&lines=100'
      )
    );
  });

  it('splits source from target on the first colon only', async () => {
    apiMock.get.mockImplementation((endpoint: string) => {
      if (endpoint.includes('/logs/targets'))
        return Promise.resolve({ targets: [{ source: 'journald', name: 'a:b:c' }] });
      if (endpoint.includes('/logs?')) return Promise.resolve({ lines: [] });
      return Promise.reject(new Error(`unexpected ${endpoint}`));
    });
    renderPanel();
    const select = (await screen.findAllByRole('combobox'))[0];
    await waitFor(() => expect(select.querySelectorAll('option')).toHaveLength(2));

    fireEvent.change(select, { target: { value: 'journald:a:b:c' } });
    await waitFor(() =>
      expect(apiMock.get).toHaveBeenCalledWith(
        '/services/svc-1/logs?source=journald&target=a%3Ab%3Ac&lines=200'
      )
    );
  });

  it('renders the empty state when the target has no log lines', async () => {
    apiMock.get.mockImplementation((endpoint: string) => {
      if (endpoint.includes('/logs/targets')) return Promise.resolve({ targets: TARGETS });
      if (endpoint.includes('/logs?')) return Promise.resolve({ lines: [] });
      return Promise.reject(new Error(`unexpected ${endpoint}`));
    });
    renderPanel();
    const select = await readyTargetSelect();
    fireEvent.change(select, { target: { value: 'docker:app' } });

    expect(await screen.findByText('serviceLogs.noLogs')).toBeInTheDocument();
  });
});
