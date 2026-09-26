import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ServiceMetricsPanel } from './ServiceMetricsPanel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const apiMock = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: apiMock }));

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ServiceMetricsPanel serviceId="svc-1" />
    </QueryClientProvider>
  );
}

describe('ServiceMetricsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the loading state first', () => {
    apiMock.get.mockReturnValue(new Promise(() => {}));
    renderPanel();
    expect(screen.getByText('common.loading')).toBeInTheDocument();
  });

  it('renders container gauges with usage bars', async () => {
    apiMock.get.mockResolvedValue({
      containers: [
        { name: 'app', cpuPct: 12.34, memUsage: '100MiB / 1GiB', memPct: 9.8 },
        { name: 'db', cpuPct: 95.2, memUsage: '900MiB / 1GiB', memPct: 88.1 },
      ],
    });
    renderPanel();

    expect(await screen.findByText('app')).toBeInTheDocument();
    expect(screen.getByText('12.3%')).toBeInTheDocument();
    expect(screen.getByText('9.8%')).toBeInTheDocument();
    expect(screen.getByText('95.2%')).toBeInTheDocument();
    // usage is exposed as a tooltip
    expect(screen.getByTitle('100MiB / 1GiB')).toBeInTheDocument();
  });

  it('colours bars by threshold', async () => {
    apiMock.get.mockResolvedValue({
      containers: [
        { name: 'hot', cpuPct: 95, memUsage: '', memPct: 71 },
        { name: 'warm', cpuPct: 70, memUsage: '', memPct: 50 },
        { name: 'cool', cpuPct: 10, memUsage: '', memPct: 69 },
      ],
    });
    const { container } = renderPanel();
    await screen.findByText('hot');

    const bars = container.querySelectorAll('.h-full.rounded-full') as NodeListOf<HTMLElement>;
    expect(bars[0]).toHaveClass('bg-red-500'); // cpu 95
    expect(bars[1]).toHaveClass('bg-amber-500'); // mem 71
    expect(bars[2]).toHaveClass('bg-amber-500'); // cpu 70 (>=70)
    expect(bars[5]).toHaveClass('bg-accent-600'); // mem 69
  });

  it('clamps bar width at 100%', async () => {
    apiMock.get.mockResolvedValue({
      containers: [{ name: 'spike', cpuPct: 340, memUsage: '', memPct: 0 }],
    });
    const { container } = renderPanel();
    await screen.findByText('spike');
    const bar = container.querySelector('.h-full.rounded-full') as HTMLElement;
    expect(bar.style.width).toBe('100%');
  });

  it.each([
    ['error', 'down'],
    ['empty list', 'empty'],
  ])('renders nothing on %s', async (_label, mode) => {
    if (mode === 'down') apiMock.get.mockRejectedValue(new Error('down'));
    else apiMock.get.mockResolvedValue({ containers: [] });

    const { container } = renderPanel();
    // wait until the query settles and the panel removes itself
    await waitFor(() => expect(container).toBeEmptyDOMElement(), { timeout: 2000 });
  });
});
